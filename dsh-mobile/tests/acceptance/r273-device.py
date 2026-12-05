"""Private PCM injection and audio receipts for the simulator selected by the device plugin."""
import base64
import hashlib
import json
import math
import re
import runpy
import struct
import subprocess
import sys
import psutil
from pathlib import Path

here = Path(__file__).resolve().parent
archive = here.parents[2] / '_test-artifacts/r273-realtime-voice-aec-vad'
managed = runpy.run_path(str(here / 'r272-benchmark.py'))
selected = json.loads((archive / 'selected-device.json').read_text(encoding='utf8'))
assert selected['platform'] == 'android' and selected['state'] == 'Booted' and selected['thisTaskActive']
uid = selected['udid']
pkg = 'com.dshoutpost.p1.r273'
folder = 'files/voice-call-test'

def device(*args, data=None):
    cmd = managed['selected'](uid)
    return subprocess.run(cmd + list(args), input=data, capture_output=True, check=True).stdout

def shell(*args):
    return device('shell', *args).decode('utf8', 'replace').strip()

def record(name, value):
    (archive / name).write_text(json.dumps(value, indent=2, ensure_ascii=False), encoding='utf8')

def state():
    return {'udid': uid, 'settings': {key: shell('settings', 'get', scope, key) for scope, key in managed['settings']},
            'reverse': device('reverse', '--list').decode().strip(), 'package': shell('pm', 'list', 'packages', pkg),
            'wifi': shell('settings', 'get', 'global', 'wifi_on'), 'mobileData': shell('settings', 'get', 'global', 'mobile_data')}

def put(filename, payload):
    assert re.fullmatch(r'[a-z0-9.-]+', filename)
    tmp = folder + '/pending-' + filename
    device('shell', 'run-as', pkg, 'sh', '-c', "'base64 -d > " + tmp + ' && mv ' + tmp + ' ' + folder + '/' + filename + "'", data=base64.b64encode(payload) + b'\n')

action = sys.argv[1]
if action == 'before':
    s = state(); assert not s['package'] and not s['reverse']; record('before.json', s)
elif action == 'prepare':
    assert not device('reverse', '--list').strip()
    device('reverse', 'tcp:29373', 'tcp:29373'); shell('run-as', pkg, 'mkdir', '-p', folder)
    put('live-local-asr', b'yes')
elif action == 'offline':
    isolated = state()
    assert isolated['wifi'] == '0' and isolated['mobileData'] == '0'
    record('offline.json', isolated)
elif action == 'unmap':
    device('reverse','--remove','tcp:29373')
elif action == 'map':
    assert not device('reverse','--list').strip(); device('reverse','tcp:29373','tcp:29373')
elif action == 'stop-stub':
    listeners = [c for c in psutil.net_connections(kind='tcp') if c.status == 'LISTEN' and c.laddr.port == 29373]
    for sock in listeners:
        process = psutil.Process(sock.pid)
        assert sock.laddr.ip == '127.0.0.1' and any((Path(process.cwd()) / arg).resolve() == here / 'r273-loopback.mjs' for arg in process.cmdline()[1:])
        process.terminate(); process.wait(8)
    remaining = [c.laddr.ip for c in psutil.net_connections(kind='tcp') if c.status == 'LISTEN' and c.laddr.port == 29373]
    assert not remaining; record('host-cleanup.json', {'port':29373,'listeners':remaining})
elif action == 'pcm':
    hz = int(sys.argv[2]) if len(sys.argv) > 2 else 310
    gain = int(sys.argv[3]) if len(sys.argv) > 3 else 7200
    voice = b''.join(struct.pack('<h', round(gain * math.sin(2 * math.pi * i * hz / 24000))) for i in range(12000))
    signal = bytes(14400) + voice + bytes(28800)
    put('next-24k.pcm', signal)
    record('pcm-' + str(hz) + '.json', {'rate': 24000, 'channels': 1, 'bits': 16, 'quietLeadMs': 300, 'toneMs': 500, 'quietTailMs': 600,
           'frequencyHz': hz, 'amplitude': gain, 'bytes': len(signal), 'sha256': hashlib.sha256(signal).hexdigest()})
elif action == 'advance':
    ms = int(sys.argv[2]); assert 0 <= ms <= 300000; put('input', ('advance\n' + str(ms)).encode())
elif action == 'local-turn':
    put('input', 'final\n今天适合做什么？'.encode())
elif action == 'audio':
    label = sys.argv[2]; assert re.fullmatch('[a-z-]+', label)
    dump = shell('dumpsys', 'audio')
    start = dump.find('Audio Focus stack entries'); end = dump.find('focus commands', start)
    focus = dump[start:end].split('Multi Audio Focus')[0] if end > start >= 0 else ''
    rows = [x.strip()[:650] for x in dump.splitlines() if ('mode owner' in x.lower() or 'Actual mode' in x or 'Requested mode' in x or 'Audio mode:' in x)]
    conf = dump.split('RecordActivityMonitor dump', 1)[-1].split('Recording event log', 1)[0] if 'RecordActivityMonitor dump' in dump else ''
    config_lines = conf.splitlines()
    clients = [{'registration': config_lines[i - 1].strip(), 'session': line.strip()}
               for i, line in enumerate(config_lines) if i and pkg in line and line.strip().startswith('session:')]
    route = [line.strip() for line in dump.splitlines() if line.strip().startswith((
        'Applied Preferred communication device:', 'Active communication device:', 'Computed Preferred communication device:'))]
    route_clients = dump.partition('Communication route clients:')[2].partition('Computed Preferred communication device:')[0]
    record('audio-' + label + '.json', {'modes': rows[:8], 'focusOwner': pkg in focus, 'focusStack': focus[:1300],
           'recordingState': [client['session'] for client in clients], 'recordingClients': clients, 'route': route,
           'ownsCommunicationRoute': any('CommunicationRouteClient:' in line and pkg in line for line in route_clients.splitlines()),
           'captureFixturePending': 'next-24k.pcm' in shell('run-as', pkg, 'ls', folder).splitlines(),
           'serviceRunning': 'ServiceRecord{' in shell('dumpsys', 'activity', 'services', pkg + '/com.dshpocket.agent.VoiceCallService')})
elif action == 'history':
    data = json.loads(device('exec-out','run-as',pkg,'cat','files/agent-thread.json'))
    sessions = [{'id': row['id'], 'messages': [{'role': m['role'], 'text': m['text']} for m in row['messages'] if m['role'] in ('user', 'assistant', 'voice_marker')]}
                for row in data['sessions']]
    record('history.json', {'activeSessionId': data['activeSessionId'], 'sessions': sessions})
elif action == 'safety':
    matching = shell('run-as',pkg,'find','files','-name','voice-approval-check.txt').splitlines()
    protocol = [json.loads(line) for line in (archive / 'protocol.jsonl').read_text(encoding='utf8').splitlines()]
    result = {'approvalShown': any(e.get('text') == '需要你审批，请收起通话后查看。' for e in protocol),
              'filesAfterUnapprovedRequest': len(matching), 'paymentHardDenied': any(e.get('hardDenied') for e in protocol)}
    record('safety.json', result); assert result == {'approvalShown':True,'filesAfterUnapprovedRequest':0,'paymentHardDenied':True}
elif action == 'audit':
    prefs = device('exec-out','run-as',pkg,'cat','shared_prefs/voice-profiles.xml')
    uid_text = shell('pm','list','packages','-U',pkg)
    app_uid = re.search(r'uid:(\d+)', uid_text).group(1)
    logs = device('logcat','-d','--uid='+app_uid)
    result = {'encryptedEntry': b'secret.loopback' in prefs, 'preferenceMatches': prefs.count(b'local-test'),
              'appLogMatches': logs.count(b'local-test'), 'appLogBytes': len(logs), 'fatalExceptions': logs.count(b'FATAL EXCEPTION:')}
    record('credentials.json', result)
    assert result['encryptedEntry'] and not any(result[k] for k in ('preferenceMatches','appLogMatches','fatalExceptions'))
elif action == 'events':
    label = sys.argv[2] if len(sys.argv) > 2 else 'device-events'
    assert re.fullmatch('[a-z-]+', label)
    data = device('exec-out', 'run-as', pkg, 'cat', folder + '/events.jsonl'); (archive / (label + '.jsonl')).write_bytes(data)
    print(data.decode('utf8')[-1900:].encode('ascii','backslashreplace').decode())
elif action == 'motion':
    shell('settings','put','global','animator_duration_scale','0')
elif action == 'normal-motion':
    before = json.loads((archive / 'before.json').read_text(encoding='utf8'))['settings']['animator_duration_scale']
    if before == 'null': shell('settings','delete','global','animator_duration_scale')
    else: shell('settings','put','global','animator_duration_scale',before)
elif action == 'restore':
    before = json.loads((archive / 'before.json').read_text(encoding='utf8'))
    for scope, key in managed['settings']:
        value = before['settings'][key]
        if shell('settings','get',scope,key) != value:
            if value == 'null': shell('settings','delete',scope,key)
            else: shell('settings','put',scope,key,value)
    if 'tcp:29373' in device('reverse','--list').decode(): device('reverse','--remove','tcp:29373')
elif action == 'after':
    s = state(); record('after.json', s)
    before = json.loads((archive / 'before.json').read_text(encoding='utf8')); assert s == before, (s,before)
else:
    raise ValueError(action)
