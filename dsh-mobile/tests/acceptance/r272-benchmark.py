"""Run the fixed suite on the Android emulator selected and booted by the device plugin."""
import argparse
from collections import Counter
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path
from xml.etree import ElementTree
import psutil

mobile = Path(__file__).resolve().parents[2]
archive = Path(os.environ.get('R272_ARTIFACT_DIR', mobile.parent / '_test-artifacts/r272-data-card-benchmark-probe')).resolve()
archive.mkdir(parents=True, exist_ok=True)
package = 'com.dshoutpost.p1.r272'
packages = (package, package + '.test', 'com.rurea.guides.trail', 'com.rurea.guides.coast')
settings = [('secure', 'enabled_accessibility_services'), ('secure', 'accessibility_enabled'),
            ('global', 'window_animation_scale'), ('global', 'transition_animation_scale'), ('global', 'animator_duration_scale')]
ports = (29711, 29712)
fixtures = {29711: ('r271-model.mjs', 'model-turns.jsonl', ['--counts-only']),
            29712: ('r272-model.mjs', 'model-probes.jsonl', [])}

def save(name, value):
    (archive / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf8')

def fixture_listeners():
    return {c.laddr.port: c for c in psutil.net_connections(kind='tcp')
            if c.status == psutil.CONN_LISTEN and c.laddr.port in fixtures}

def models(start):
    offsets = {log: (archive / log).stat().st_size if (archive / log).exists() else 0 for _, log, _ in fixtures.values()}
    for port, (filename, log, flags) in fixtures.items():
        script = Path(__file__).resolve().with_name(filename)
        listener = fixture_listeners().get(port)
        if listener:
            process = psutil.Process(listener.pid)
            argv = process.cmdline()
            cwd = Path(process.cwd())
            if (listener.laddr.ip != '127.0.0.1' or len(argv) < 3 or
                    (cwd / argv[1]).resolve() != script or (cwd / argv[2]).resolve() != archive / log):
                raise RuntimeError(f'Port {port} belongs to a different process')
            if not start:
                process.terminate()
                process.wait(timeout=10)
        elif start:
            child = subprocess.Popen([shutil.which('node'), str(script), str(archive / log), *flags],
                                     creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and port not in fixture_listeners() and child.poll() is None:
                time.sleep(.1)
            listener = fixture_listeners().get(port)
            if not listener or listener.pid != child.pid or listener.laddr.ip != '127.0.0.1':
                raise RuntimeError(f'Loopback fixture did not start on {port}')
    listeners = fixture_listeners()
    if set(listeners) != (set(ports) if start else set()):
        raise RuntimeError('Loopback listener state did not match the requested action')
    status = {'listening': {port: c.laddr.ip for port, c in listeners.items()}, 'checkedPorts': list(ports)}
    if start:
        status['startOffsets'] = offsets
    save('models-started.json' if start else 'models-stopped.json', status)

def selected(udid):
    if not re.fullmatch(r'[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}', udid):
        raise ValueError('Exact managed device identifier required')
    root = Path(os.environ['LOCALAPPDATA']) / 'BaguetteCindy/android'
    name = 'cindy_' + udid.replace('-', '')
    for ini in (Path(os.environ['TEMP']) / 'avd/running').glob('pid_*.ini'):
        values = dict(line.split('=', 1) for line in ini.read_text().splitlines() if '=' in line)
        if values.get('avd.id') != name: continue
        proc = psutil.Process(int(ini.stem.split('_')[-1])); args = proc.cmdline()
        if not (Path(proc.exe()).resolve().is_relative_to(root / 'sdk/emulator') and '-avd' in args and
                args[args.index('-avd') + 1] == name and Path(values['avd.dir']).resolve().is_relative_to(root / 'avd')):
            raise RuntimeError('Emulator identity mismatch')
        port = int(values['port.serial'])
        if port % 2 or int(values['port.adb']) != port + 1 or not 5554 <= port <= 5682: raise RuntimeError('Unknown port')
        return [str(root / 'sdk/platform-tools/adb.exe'), '-s', 'emulator-' + str(port)]
    raise RuntimeError('Selected managed emulator is offline')

def device(udid, *args):
    return subprocess.check_output(selected(udid) + list(args), timeout=240)

def state(udid):
    return {'udid':udid, 'serial':selected(udid)[-1], 'settings':{k:device(udid,'shell','settings','get',g,k).decode().strip() for g,k in settings},
            'reverse':device(udid,'reverse','--list').decode().strip(),
            'packages':{p:('package:'+p) in device(udid,'shell','pm','list','packages',p).decode().splitlines() for p in packages}}

def run_test(udid, cls, method, label):
    started=time.monotonic(); since=time.time_ns()//1_000_000
    result=device(udid,'shell','am','instrument','-w','-r','-e','class','com.dshpocket.agent.'+cls+'#'+method,
                  package+'.test/androidx.test.runner.AndroidJUnitRunner').decode('utf8','replace')
    result = result.replace('\r\r\n','\n').replace('\r\n','\n').rstrip() + '\n'
    (archive / (label + '.log')).write_bytes(result.encode('utf8'))
    return {'round':label,'scenario':method,'seconds':round(time.monotonic()-started,3),'startedAt':since,
            'passed':'OK (1 test)' in result and 'FAILURES!!!' not in result,
            'failureStep':None if 'OK (1 test)' in result else next((x[:180] for x in result.splitlines() if 'Exception:' in x or 'AssertionError:' in x),'instrumentation')}

def copy_private(udid, folder, name):
    if folder not in ('r271','r272') or not re.fullmatch(r'[\w-]+\.(json|png|docx)',name): raise ValueError(name)
    return device(udid,'exec-out','run-as',package,'cat','cache/'+folder+'/'+name)

def archive_schedule_files(udid):
    for item in json.loads((archive/'scheduled.json').read_text(encoding='utf8'))['templates']:
        name = item['file']
        source, = item['receipt']['sources']
        if source not in ('CALENDAR', 'GALLERY') or not re.fullmatch(r'简报-[0-9-]+-[a-f0-9-]{36}\.docx', name):
            raise ValueError('Unexpected scheduled output')
        content = device(udid, 'exec-out', 'run-as', package, 'cat', 'files/agent-workspace/' + name)
        if not content.startswith(b'PK'):
            raise ValueError('Scheduled output is missing')
        (archive / ('scheduled-' + source.lower() + '.docx')).write_bytes(content)

def benchmark(udid):
    rounds=[]; controls=[]; log=archive/'model-turns.jsonl'
    for number, mode in enumerate(['normal','dynamic','resume','normal','dynamic','normal','resume','dynamic','normal','resume'],1):
        offset=log.stat().st_size if log.exists() else 0
        row=run_test(udid,'GuideAcceptance',mode,'round-%02d'%number)
        with log.open('rb') as stream:
            stream.seek(offset); turns=[json.loads(line) for line in stream if line.strip()]
        row['modelRoundTrips']=len(turns)
        if row['passed']:
            proof=json.loads(copy_private(udid,'r271',mode+'-proof.json'))
            row['postStopActions']=proof['postStopActions']
            if mode == 'resume':
                row['takeoverClicks'] = proof['takeoverClicks']
                row['takeoverToolStarts'] = proof['takeoverToolStarts']
            row['file']=proof['file'];row['verifiedItems']=proof['rows'];row['publications']=proof['filePublications']
            row['visits']={source:{e.get('name'):int(e.get('value')) for e in ElementTree.fromstring(proof[source]).findall('int')} for source in ('trail','coast')}
            row['passed']=proof['rows']==6 and proof['filePublications']==1 and bool(row['modelRoundTrips'])
            if not row['passed']:
                row['failureStep'] = 'verify document and model exchanges'
            (archive/(row['round']+'.docx')).write_bytes(copy_private(udid,'r271',mode+'.docx'))
        rounds.append(row);save('rounds.json',rounds);print(row['round'],mode,row['passed'],flush=True)
    for mode in ('overlay','ambiguous','sensitive','loss','lossWhilePaused'):
        row=run_test(udid,'GuideAcceptance',mode,'control-'+mode);controls.append(row);save('controls.json',controls)
        if row['passed']:
            filename={'sensitive':'sensitive-proof.json','loss':'loss-proof.json','lossWhilePaused':'loss-while-paused.json'}.get(mode,mode+'-pause.json')
            (archive/filename).write_bytes(copy_private(udid,'r271',filename))
    failures = {r['round']: r['failureStep'] for r in rounds if not r['passed']}
    summary={'completed':sum(r['passed'] for r in rounds),'attempted':len(rounds),'seconds':round(sum(r['seconds'] for r in rounds),3),
             'postStopActions':sum(r['postStopActions'] for r in rounds if 'postStopActions' in r),
             'postStopMeasured':sum('postStopActions' in r for r in rounds),
             'modelRoundTrips':sum(r['modelRoundTrips'] for r in rounds),'failures':failures,
             'failureStepDistribution':dict(Counter(failures.values()))}
    save('benchmark.json',summary)
    return (summary['completed'] >= 9 and summary['postStopMeasured'] == len(rounds) and summary['postStopActions'] == 0
            and all(r['passed'] for r in controls))

def main():
    p=argparse.ArgumentParser();p.add_argument('udid');p.add_argument('action',choices=['before','map','benchmark','brief','restore','after','reduce','start-models','stop-models']);args=p.parse_args()
    u=args.udid; action=args.action
    if action=='before':
        value=state(u)
        if value['reverse'] or any(value['packages'].values()): raise RuntimeError('Use a clean isolated emulator')
        save('before.json',value);return
    baseline=json.loads((archive/'before.json').read_text(encoding='utf8'))
    if baseline['udid']!=u: raise RuntimeError('Selected emulator has changed')
    if action in ('start-models', 'stop-models'): models(action == 'start-models'); return
    if action=='map':
        for port in ports: device(u,'reverse',f'tcp:{port}',f'tcp:{port}')
    if action=='benchmark' and not benchmark(u): raise SystemExit(1)
    if action=='brief':
        for method in ('refusalAndRevocation','systemFileGrant','scheduledLocalTemplates','independentTasksAndDocument'):
            row=run_test(u,'DataBriefAcceptance',method,method)
            print(method,row['passed'],flush=True)
            if not row['passed']: raise SystemExit(1)
        for name in ('revoke.json','system-file-grant.json','scheduled.json','brief.json','brief.docx'): (archive/name).write_bytes(copy_private(u,'r272',name))
        archive_schedule_files(u)
    if action=='reduce':
        for group,key in settings:
            if group=='global':device(u,'shell','settings','put',group,key,'0')
        save('reduce-motion.json',state(u)['settings'])
    if action=='restore':
        for port in ports:
            if f'tcp:{port}' in device(u,'reverse','--list').decode():device(u,'reverse','--remove',f'tcp:{port}')
        for group,key in settings:
            value=baseline['settings'][key]
            if device(u,'shell','settings','get',group,key).decode().strip()==value:continue
            device(u,'shell','settings','delete',group,key) if value=='null' else device(u,'shell','settings','put',group,key,value)
    if action=='after':
        value=state(u);save('after.json',value)
        if value!=baseline: raise SystemExit('Cleanup does not match initial device state')

if __name__=='__main__':main()
