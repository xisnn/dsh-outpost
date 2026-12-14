"""Host evidence and fixtures for the one Android emulator selected by the simulator plugin."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import time
import psutil

here = Path(__file__).resolve().parent
archive = here.parents[2] / '_test-artifacts/r275-buddies-memory-dream-heartbeat'
out = archive / 'sandbox-recheck' if '--sandbox-recheck' in sys.argv else archive
managed = runpy.run_path(str(here / 'r272-benchmark.py'))
pkg = 'com.dshoutpost.p1.r275'
port = 29375
remote_fixture = '/sdcard/Documents/Rurea-R275-Acceptance'
script = here / 'r275-loopback.mjs'

def save(name, value):
    (out / name).write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', encoding='utf8')

def adb(*args, data=None):
    receipt = json.loads((out/'selected-device.json').read_text(encoding='utf8'))
    assert receipt['state'] == 'Booted' and receipt['platform'] == 'android' and receipt['thisTaskActive']
    target = managed['selected'](receipt['udid'])
    assert target[-2] == '-s' and re.fullmatch(r'emulator-\d+',target[-1])
    return subprocess.run(target+list(args),input=data,capture_output=True,check=True,timeout=60).stdout

def shell(*args):
    return adb('shell',*args).decode('utf8').strip()

def state():
    return {'settings':{k:shell('settings','get',g,k) for g,k in managed['settings']},
            'reverse':adb('reverse','--list').decode().strip(),'package':shell('pm','list','packages',pkg)}

def listener():
    return next((s for s in psutil.net_connections('tcp') if s.status==psutil.CONN_LISTEN and s.laddr.port==port),None)

def model(start):
    sock=listener()
    if sock:
        p=psutil.Process(sock.pid); assert sock.laddr.ip=='127.0.0.1' and str(script) in p.cmdline() and str(out) in p.cmdline()
        if not start: p.terminate();p.wait(10)
    elif start:
        subprocess.Popen([shutil.which('node'),str(script),str(out)],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    for _ in range(30):
        if bool(listener())==start: break
        time.sleep(.2)
    assert bool(listener())==start
    save('host-model-'+('start' if start else 'stop')+'.json',{'ip':'127.0.0.1','port':port,'listening':start})

def rows(directory=None):
    path = (directory or out) / 'protocol.jsonl'
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding='utf8').splitlines() if line]

def owners(): return next(x['data'] for x in rows() if x.get('name')=='owners')

def files(path): return adb('exec-out','run-as',pkg,'cat',path)

def query(path, sql):
    raw=adb('shell','-T','run-as',pkg,'sqlite3','-batch','-readonly',path,data=('.bail on\n'+sql+';\n').encode('utf8')).decode('utf8').strip()
    return json.loads(raw) if raw else []

def sandbox_proof_name(stage):
    match = re.fullmatch(r'sandbox(?:/([0-9]+))?', stage)
    assert match, stage
    return 'proof-' + (match[1] or '1') + '.txt'

def buddy_workspace(owner):
    assert re.fullmatch(r'buddy-[0-9a-f-]{36}', owner)
    return 'files/buddies/' + owner + '/workspace'

def sandbox_result(events, stage):
    calls = [e for e in events if e.get('scenario') == 'sandbox' and e.get('stage') == stage]
    assert calls and calls[-1]['receipts'], 'Missing sandbox tool receipt for ' + stage
    raw = calls[-1]['receipts'][-1]
    assert raw.startswith('{'), (stage, raw)
    receipt = json.loads(raw)
    assert receipt['code'] == 'SANDBOX_OK' and receipt['exitCode'] == 0, (stage, receipt)
    assert receipt['stdout'].splitlines() == ['/workspace', '青岚私仓']
    assert sandbox_proof_name(stage) in receipt['producedFiles'], (stage, receipt)
    return receipt

def workspace_names(owner):
    return shell('run-as', pkg, 'ls', buddy_workspace(owner)).splitlines()

def audit(label):
    ids=owners(); snap={}
    if label!='deleted':
        for owner in ('a','b'):
            id=ids[owner]; assert re.fullmatch(r'buddy-[0-9a-f-]{36}',id)
            directory='files/buddies/'+id
            snap[owner]={'personaSha256':hashlib.sha256(files(directory+'/persona/SOUL.md')).hexdigest(),
                         'workspace':shell('run-as',pkg,'ls',directory+'/workspace'),
                         'fileHash':hashlib.sha256(files(directory+'/workspace/同名.md')).hexdigest()}
            snap[owner]['cards']=query(directory+'/topics.db','SELECT json_group_array(json_array(title,body,pin)) FROM (SELECT * FROM card ORDER BY title)')
        snap['sensitiveRows']=query('databases/chat-index.db',"SELECT count(*) FROM safe_turn WHERE body LIKE '%口令提示%' OR body LIKE '%墨色锦盒%'")
        snap['safeTurns']=query('databases/chat-index.db','SELECT json_group_array(json_array(owner,n)) FROM (SELECT owner,count(*) n FROM safe_turn GROUP BY owner)')
        assert not snap['sensitiveRows'] and snap['a']['fileHash']!=snap['b']['fileHash']
        assert all('不应出现.md' not in snap[k]['workspace'] and 'SOUL.md' not in snap[k]['workspace'] for k in ('a','b'))
        if label!='initial':
            initial=json.loads((out/'audit-initial.json').read_text(encoding='utf8'))
            assert all(initial[k]['personaSha256']==snap[k]['personaSha256'] for k in ('a','b'))
            assert query('databases/chat-index.db',"SELECT count(*) FROM safe_turn WHERE body='我喜欢喝茶。'")>0
    else:
        root='files/agent-workspace/保留的产出';kept=shell('run-as',pkg,'ls',root).splitlines()
        assert kept==[ids['a']]
        same=hashlib.sha256(files(root+'/'+ids['a']+'/同名.md')).hexdigest()
        expected=json.loads((out/'audit-initial.json').read_text(encoding='utf8'))
        assert same==expected['a']['fileHash'] and same!=expected['b']['fileHash']
        assert '南门' in files(root+'/'+ids['a']+'/交接清单.md').decode('utf8')
        snap={'privateDirectories':shell('run-as',pkg,'ls','files/buddies'),'active':json.loads(files('files/agent-thread.json'))['activeSessionId'],
              'keptOwner':kept[0],'publicFileSha256':same,'publicFiles':shell('run-as',pkg,'ls',root+'/'+ids['a']).splitlines(),
              'externalFile':adb('exec-out','cat',remote_fixture+'/验收记录.md').decode('utf8')}
    snap['wakeJobs']=shell('dumpsys','jobscheduler',pkg).count('AgentScheduledWakeJob')
    save('audit-'+label+'.json',snap)
    if label=='deleted': assert not snap['privateDirectories'] and snap['active']==ids['ordinary']

def verify_protocol():
    events=rows(); models=[e for e in events if e.get('event')=='model']
    def receipts(name):return [e['data'] for e in events if e.get('name')==name]
    def requests(stage):return [e for e in models if e.get('stage')==stage]
    def evidence(name):return json.loads((out/name).read_text(encoding='utf8'))
    memory=receipts('memory')[0];assert memory['before']==memory['undo'] and memory['foreignUnchanged'] and memory['personaUnchanged']
    relevant=[e for e in requests('memory') if e['scenario']=='recall'];assert len(relevant)>=2
    assert len({e['systemHash'] for e in relevant})==1 and all(e['indexChars']<=220 and not e['detailsInSystem'] and e['recalledTitle'] for e in relevant)
    assert all(not e['ownerB'] and not e['foreign'] for e in models if e['ownerA'])
    assert any(e['ownerB'] and e['foreign'] and not e['ownerA'] for e in models)
    assert any(not e['recalledTitle'] for e in requests('memory') if e['scenario']=='chat' and e['ownerA'])
    assert any('DENIED: SOUL_PATH_DENIED' in text for e in requests('confirm') for text in e['receipts'])
    start=next(e['at'] for e in events if e.get('name')=='idle-enabled');end=next(e['at'] for e in events if e.get('name')=='idle-done')
    assert end>start and not any(start<e['at']<end for e in models)
    skips=receipts('skip');assert {e['branch'] for e in skips}=={'disabled','miss','quiet','cooldown'} and all(e['before']==e['after'] and e['requests']==0 for e in skips)
    sent=receipts('heart');assert all(e['result']=='sent' and e['notified'] and e['requests']==1 for e in sent)
    heart=[e for e in models if e['scenario']=='heart'];assert all(e['tools']==0 and e['ownerA'] and e['recalledTitle'] and not e['seenSensitive'] for e in heart)
    assert all(e['result']=='no_safe_text' for e in receipts('heart-tools'))
    assert len([e for e in requests('heart-tools/2') if e.get('action')=='workspace_write'])==1
    jobs=receipts('parallel');returns=receipts('returned'); assert len(jobs)==len(returns)>0
    for j,r in zip(jobs,returns):
        assert j['child']==r['childId'] and j['childPhase']=='waiting_user' and j['mainPhase']=='completed'
        assert r['deliverables'][0]['relativePath']=='@library/'+j['main']+'/交接清单.md'
    extra = archive / 'sandbox-recheck'
    sandbox_dir = extra if (extra / 'protocol.jsonl').is_file() else out
    sandbox_events = rows(sandbox_dir)
    stage = next(e['stage'] for e in reversed(sandbox_events) if e.get('scenario') == 'sandbox')
    sandbox = sandbox_result(sandbox_events, stage)
    proof = json.loads((sandbox_dir / 'sandbox-proof.json').read_text(encoding='utf8'))
    assert proof['stage'] == stage and proof['tool'] == sandbox and proof['absentBefore'] and proof['absentFromB']
    assert proof['name'] == sandbox_proof_name(stage) and proof['content'] == Path(proof['name']).stem
    if sandbox_dir == extra:
        installed = json.loads((extra / 'install-check.json').read_text(encoding='utf8'))['result']
        assert installed['matchesLocal'] and installed['fingerprint'] == evidence('install-final-check.json')['result']['fingerprint']
    assert all(not e['foreign'] for e in receipts('sandbox'))
    assert receipts('cold-isolation')[-1]['searchScopes']==3 and receipts('cold-isolation')[-1]['restored']
    assert evidence('audit-final.json')['sensitiveRows']==0 and evidence('audit-deleted.json')['privateDirectories']==''
    assert receipts('zero')[-1]['active']==owners()['ordinary']
    save('protocol-audit.json',{'residentChars':relevant[0]['indexChars'],'residentLimit':220,'stableSystemHash':relevant[0]['systemHash'],
         'scopedSearch':receipts('cold-isolation')[-1],'dream':memory['summary'],'idleObservedSeconds':round((end-start)/1000),'idleModelRequests':0,
         'sensitiveProbeRows':0,'skips':skips,'greetings':sent,'unsafeReplies':receipts('heart-tools'),
         'backgroundRuns':len(jobs),'returnedFiles':[r['deliverables'][0]['name'] for r in returns], 'sandbox':sandbox,'sandboxStage':stage,'zero':receipts('zero')[-1]})

op=sys.argv[1]
if op=='before':
    s=state();assert not s['package'] and not s['reverse']
    save('before.json',s)
elif op=='start':
    assert not adb('reverse','--list').strip()
    check=subprocess.run(managed['selected'](json.loads((out/'selected-device.json').read_text())['udid'])+['shell','test','-e',remote_fixture],capture_output=True)
    assert check.returncode==1,'existing directory';shell('mkdir','-p',remote_fixture)
    model(True);adb('reverse','tcp:'+str(port),'tcp:'+str(port))
elif op=='restart-model':
    model(False); model(True)
elif op=='pack':
    source=archive.parent/'r266-sandbox-bridge-pty'/'x86_64'; manifest=json.loads((source/'manifest.json').read_text()); bundle=source/'rurea-practical-x86_64.zip'
    assert hashlib.sha256(bundle.read_bytes()).hexdigest()==manifest['sha256'];save('pack.json',manifest)
    adb('push',str(bundle),remote_fixture+'/Rurea-Linux.zip')
elif op in ('stage','run'):
    stage=sys.argv[2];assert re.fullmatch(r'[a-z-]+(?:/[0-9]+)?',stage)
    sandbox_run = op == 'run' and stage.split('/')[0] == 'sandbox'
    if sandbox_run:
        ids = owners()
        proof = sandbox_proof_name(stage)
        assert all(proof not in workspace_names(ids[key]) for key in ('a', 'b')), 'Use a fresh sandbox run number'
    offset=len(rows());(out/'stage.txt').write_text(stage,encoding='utf8')
    if op=='run':
        end=time.monotonic()+180
        while time.monotonic()<end:
            for item in rows()[offset:]:
                if item.get('name') in ('ready','failure') and item.get('data',{}).get('stage')==stage:
                    if sandbox_run and item['name'] == 'ready':
                        result = sandbox_result(rows()[offset:], stage)
                        content = files(buddy_workspace(ids['a']) + '/' + proof).decode('utf8').strip()
                        assert content == Path(proof).stem and proof not in workspace_names(ids['b'])
                        save('sandbox-proof.json', {'stage': stage, 'name': proof, 'content': content,
                             'owner': ids['a'], 'absentBefore': True, 'absentFromB': True, 'tool': result})
                    print(json.dumps(item,ensure_ascii=False));sys.exit(int(item['name']=='failure'))
            time.sleep(.4)
        raise TimeoutError(stage)
elif op=='kept':
    ids=owners();session=json.loads(files('files/agent-thread.json'));private=shell('run-as',pkg,'ls','files/buddies').splitlines()
    assert private==[ids['b']] and [r['id'] for r in session['sessions'] if r.get('buddyId')]==[ids['b']]
    public=shell('run-as',pkg,'ls','files/agent-workspace/保留的产出/'+ids['a']).splitlines();assert '交接清单.md' in public
    assert files('files/buddies/'+ids['b']+'/workspace/同名.md').decode('utf8')=='晚星私仓'
    assert query('databases/chat-index.db',"SELECT count(*) FROM safe_turn WHERE owner='"+ids['a']+"'")==0
    save('deletion-keep.json',{'remainingBuddies':private,'publicFiles':public,'removedOwnerSearchRows':0})
elif op=='persona-reset':
    ids=owners();initial=json.loads((out/'audit-initial.json').read_text(encoding='utf8'))
    hashes={k:hashlib.sha256(files('files/buddies/'+ids[k]+'/persona/SOUL.md')).hexdigest() for k in ('a','b')}
    assert hashes['a']==initial['a']['personaSha256'] and hashes['b']!=initial['b']['personaSha256']
    save('editor-reset.json',{'edited':ids['b'],'active':json.loads(files('files/agent-thread.json'))['activeSessionId'],'hashes':hashes})
elif op=='avatar':
    ids=owners(); records=json.loads(files('files/agent-thread.json'))['sessions']; b=next(r for r in records if r['id']==ids['b'])
    blob=files('files/buddies/'+ids['b']+'/avatar.png'); assert blob.startswith(b'\x89PNG\r\n\x1a\n') and '/'+ids['b']+'/avatar.png' in b['avatar']
    save('album-avatar.json',{'buddyId':ids['b'],'width':int.from_bytes(blob[16:20],'big'),'height':int.from_bytes(blob[20:24],'big'),'sha256':hashlib.sha256(blob).hexdigest()})
elif op=='notifications':
    shell('pm','grant',pkg,'android.permission.POST_NOTIFICATIONS')
elif op=='default-clocks':
    jobs = {}
    for job in ('2201', '2202'):
        try:
            reply = shell('cmd', 'jobscheduler', 'get-job-state', '-u', '0', pkg, job)
        except subprocess.CalledProcessError as error:
            reply = (error.stdout + error.stderr).decode('utf8').strip()
        assert 'could not find job' in reply.lower() and job in reply, reply
        jobs[job] = reply
    save('default-clocks.json', {'package': pkg, 'registeredJobs': 0, 'systemResponses': jobs})
elif op=='grant-diagnostic':
    uid=shell('run-as',pkg,'id','-u');print('uid',uid)
    for group in [('uri_grants',),('activity','permissions'),('activity','uri-permissions')]:
        lines=shell('dumpsys',*group).splitlines();print(group,len(lines),lines[:1]);
        for i,line in enumerate(lines):
            if pkg in line or uid in line or 'R275-Acceptance' in line:print(lines[max(0,i):i+4])
elif op=='mount-check':
    ids=owners(); text=adb('exec-out','cat',remote_fixture+'/验收记录.md').decode().strip()
    lines=shell('dumpsys','activity','permissions').splitlines()
    selected=[lines[i:i+3] for i,line in enumerate(lines) if 'Rurea-R275-Acceptance' in line and 'tree/' in line and any('targetPkg='+pkg in x for x in lines[i:i+3])]
    expected=sys.argv[2]=='bound'; persisted=any('persisted=0x3' in line for row in selected for line in row)
    assert text=='今天在南门集合。' and persisted==expected,(text,selected)
    save('directory-'+sys.argv[2]+'.json',{'owner':ids['a'],'externalFile':text,'treeGrants':selected})
elif op=='motion':
    for g,k in managed['settings']:
        if 'animation_scale' in k or k=='animator_duration_scale':shell('settings','put',g,k,'0')
    save('reduce-motion.json',state()['settings'])
elif op=='audit': audit(sys.argv[2])
elif op=='cleanup':
    model(False)
    if ('tcp:'+str(port)) in adb('reverse','--list').decode(): adb('reverse','--remove','tcp:'+str(port))
    before=json.loads((out/'before.json').read_text())
    for g,k in managed['settings']:
        val=before['settings'][k]
        if shell('settings','get',g,k)!=val:
            if val=='null':shell('settings','delete',g,k)
            else:shell('settings','put',g,k,val)
    shell('rm','-f',remote_fixture+'/验收记录.md',remote_fixture+'/Rurea-Linux.zip')
    shell('rmdir',remote_fixture)
    imported=out/'album-import.json'
    if imported.is_file():
        receipt=json.loads(imported.read_text(encoding='utf8'))['result']; path=receipt['path']
        assert receipt['udid']==json.loads((out/'selected-device.json').read_text())['udid'] and re.fullmatch(r'/sdcard/Download/cindy-[0-9a-f-]{36}\.png',path)
        assert hashlib.sha256(adb('exec-out','cat',path)).digest()==hashlib.sha256((out/'Rurea-R275-Avatar-Fixture.png').read_bytes()).digest()
        shell('rm','-f',path)
        shell('am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+path)
elif op=='verify': verify_protocol()
elif op=='after':
    after=state();save('after.json',after);assert after==json.loads((out/'before.json').read_text())
    paths = [remote_fixture]
    if (out/'album-import.json').is_file():
        album = json.loads((out/'album-import.json').read_text())['result']['path']
        assert re.fullmatch(r'/sdcard/Download/cindy-[0-9a-f-]{36}\.png', album)
        paths.append(album)
    for path in paths:
        assert shell('if','[','!','-e',path,'];','then','echo','absent;','fi')=='absent'
    assert pkg not in shell('dumpsys','activity','permissions') and listener() is None
    save('cleanup.json',{'sameSettings':True,'packagePresent':False,'reverse':after['reverse'],'loopbackListening':False,
                         'externalTestDirectoryPresent':False,'importedPhotoPresent':False,'packageUriGrants':0})
else: raise ValueError(op)
