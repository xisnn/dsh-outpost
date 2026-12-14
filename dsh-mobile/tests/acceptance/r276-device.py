"""Measure only the private Android 36 AVD selected in this task's simulator receipt."""
import argparse
import hashlib
import json
import os
import re
import runpy
import subprocess
import time
import zipfile
from pathlib import Path

here = Path(__file__).resolve().parent
archive = here.parents[2] / '_test-artifacts/r276-perf-cache-slim'
managed = runpy.run_path(str(here / 'r272-benchmark.py'))
pkg = 'com.dshoutpost.p1.r276'
port = 'tcp:29376'
parser = argparse.ArgumentParser()
parser.add_argument('phase', choices=['baseline', 'candidate'])
parser.add_argument('action', choices=['state','map','unmap','reduce','restore','cold','reset','gfx','pss','capture','journey','quotes','paired','size','usage','onboard','appearance'])
parser.add_argument('label', nargs='?', default='initial')
args = parser.parse_args()
if not re.fullmatch(r'[a-z0-9-]+', args.label): raise ValueError('Invalid label')
out = archive / args.phase
if os.environ.get('R276_PAIRED') == '1':
    out = out / 'paired'
selection = out / ('journey/device.json' if args.phase == 'baseline' and (out / 'journey/device.json').exists() else 'device.json')
receipt = json.loads((selection if selection.exists() else archive / 'selected-device.json').read_text(encoding='utf-8-sig'))
assert receipt['platform'] == 'android' and receipt['runtime'] == 'android:android-36:google_apis:x86_64'
assert receipt['state'] == 'Booted' and receipt['thisTaskActive']

def adb(*args, data=None, timeout=120):
    target = managed['selected'](receipt['udid'])
    assert target[-2] == '-s' and re.fullmatch(r'emulator-\d+', target[-1])
    return subprocess.run(target + list(args), input=data, capture_output=True, check=True, timeout=timeout).stdout

def shell(*args):
    return adb('shell', *args).decode('utf8').strip()

def save(name, value):
    (out / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf8')

def state():
    return dict(udid=receipt['udid'], serial=managed['selected'](receipt['udid'])[-1],
        settings={k:shell('settings','get',group,k) for group,k in managed['settings']},
        reverse=adb('reverse','--list').decode().strip(), packages=shell('pm','list','packages',pkg).splitlines())

if args.action == 'state': save('state-'+args.label+'.json',state())
elif args.action == 'map':
    mappings = adb('reverse','--list').decode().strip()
    if any(port in row and row.split()[-2:] != [port,port] for row in mappings.splitlines()): raise RuntimeError('Port already in use')
    adb('reverse',port,port)
elif args.action == 'unmap':
    if port in adb('reverse','--list').decode(): adb('reverse','--remove',port)
elif args.action == 'reduce':
    for group,k in managed['settings']:
        if group == 'global': shell('settings','put',group,k,'0')
    save('reduced-motion.json', state())
elif args.action == 'restore':
    original = json.loads((out/'state-initial.json').read_text(encoding='utf8'))['settings']
    for group,k in managed['settings']:
        if shell('settings','get',group,k) != original[k]:
            if original[k] == 'null': shell('settings','delete',group,k)
            else: shell('settings','put',group,k,original[k])
elif args.action == 'size':
    path = archive/'work'/(args.phase+'.apk')
    with zipfile.ZipFile(path) as apk:
        entry=apk.getinfo('assets/index.android.bundle')
        save('size.json',dict(apkBytes=path.stat().st_size,bundleBytes=entry.file_size,compressedBundleBytes=entry.compress_size,
            apkSha256=hashlib.file_digest(path.open('rb'),'sha256').hexdigest(),bundleSha256=hashlib.sha256(apk.read(entry)).hexdigest()))
elif args.action == 'cold':
    rounds=[]
    launcher=shell('cmd','package','resolve-activity','--brief','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER',pkg).splitlines()[-1]
    assert launcher.startswith(pkg+'/')
    cold_count=0
    for i in range(24):
        shell('am','force-stop',pkg)
        time.sleep(1)
        process=shell('ps','-A','-o','NAME').splitlines()
        assert pkg not in process
        result=shell('am','start','-W','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',launcher)
        assert 'Status: ok' in result, result
        cold='LaunchState: COLD' in result
        rounds.append({'round':i,'warmup':cold_count==0,'cold':cold,'processAbsent':True,'ms':int(re.search(r'TotalTime: (\d+)',result)[1]),'raw':result})
        save('cold.json',rounds)
        cold_count+=int(cold)
        time.sleep(3)
        if cold_count==8: break
    assert cold_count==8, 'Insufficient OS-confirmed cold launches'
elif args.action == 'reset': shell('dumpsys','gfxinfo',pkg,'reset')
elif args.action == 'gfx':
    (out/('gfx-'+args.label+'.txt')).write_text(shell('dumpsys','gfxinfo',pkg,'framestats'),encoding='utf8')
elif args.action == 'pss':
    (out/('mem-'+args.label+'.txt')).write_text(shell('dumpsys','meminfo',pkg),encoding='utf8')
elif args.action in ('capture', 'journey', 'quotes', 'paired'):
    instrument=adb('shell','am','instrument','-w','-r','-e','class','com.dshpocket.agent.CachePerformanceAcceptance#' + args.action,pkg+'.test/androidx.test.runner.AndroidJUnitRunner',timeout=1200).decode()
    (out/('instrument.log' if args.action == 'capture' else args.action+'.log')).write_text(instrument,encoding='utf8')
    if 'OK (1 test)' not in instrument: raise RuntimeError(instrument[-2400:])
    result_file = 'sessions.json' if args.action == 'capture' else args.action+'.json'
    (out/result_file).write_bytes(adb('exec-out','run-as',pkg,'cat','cache/r276/' + result_file))
elif args.action == 'usage':
    sql='SELECT * FROM cache_usage ORDER BY session;'
    data=adb('shell','-T','run-as',pkg,'sqlite3','-readonly','-json','databases/chat-index.db',data=sql.encode()).decode().strip()
    save('usage-db.json',json.loads(data))
elif args.action == 'onboard':
    # Write the public onboarding flag in the isolated AsyncStorage database after its first launch.
    sql="INSERT OR REPLACE INTO catalystLocalStorage(key,value) VALUES ('rurea.onboarding.v1','done');"
    adb('shell','-T','run-as',pkg,'sqlite3','databases/RKStorage',data=sql.encode())
elif args.action == 'appearance':
    # Seed the public appearance preferences of the stopped test app, then launch its normal UI.
    brand, mode = args.label.split('-')
    assert brand in ('rurea', 'hotaru') and mode in ('warm', 'dark')
    assert pkg not in shell('ps','-A','-o','NAME').splitlines()
    public = [(here.parents[1]/'src/core/brand.ts', 'BRAND_KEY', brand),
              (here.parents[1]/'src/rurea/RureaApp.tsx', 'THEME_KEY', mode)]
    for source, name, value in public:
        key = re.search(r"const " + name + r" = '([a-zA-Z0-9_.-]+)'", source.read_text('utf8'))[1]
        sql = (f"INSERT OR REPLACE INTO catalystLocalStorage(key,value) VALUES ('{key}','{value}');"
               f"SELECT value FROM catalystLocalStorage WHERE key='{key}';")
        stored = adb('shell','-T','run-as',pkg,'sqlite3','databases/RKStorage',data=sql.encode()).decode().strip()
        assert stored == value
    save('appearance-' + args.label + '.json', dict(brand=brand, mode=mode, processStopped=True))
