"""Fixture files, loopback model and cleanup for one plugin-selected Android emulator."""
import base64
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
archive = here.parents[2] / '_test-artifacts/r274-packs-fts-memory-office-check'
managed = runpy.run_path(str(here / 'r272-benchmark.py'))
package = 'com.dshoutpost.p1.r274'
port = 29374
script = here / 'r274-loopback.mjs'


def save(name, value):
    (archive / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


def device(*args, data=None):
    receipt = json.loads((archive / 'selected-device.json').read_text(encoding='utf8'))
    assert receipt['platform'] == 'android' and receipt['state'] == 'Booted' and receipt['thisTaskActive']
    cmd = managed['selected'](receipt['udid'])
    assert cmd[-2] == '-s' and re.fullmatch(r'emulator-\d+', cmd[-1])
    return subprocess.run(cmd + list(args), input=data, capture_output=True, check=True, timeout=30).stdout


def shell(*args):
    return device('shell', *args).decode('utf8').strip()


def state():
    return {'settings': {k: shell('settings', 'get', g, k) for g, k in managed['settings']},
            'reverse': device('reverse', '--list').decode().strip(), 'package': shell('pm', 'list', 'packages', package)}


def put(path, content):
    assert re.fullmatch(r'files/[\w./-]+', path) and '..' not in path
    data = base64.b64encode(content) + b'\n'
    device('shell', 'run-as', package, 'sh', '-c', "'base64 -d > " + path + "'", data=data)


def persona_stamp():
    command = "'if test -f no_backup/persona/SOUL.md; then sha256sum no_backup/persona/SOUL.md; else echo absent; fi'"
    return shell('run-as',package,'sh','-c',command).split()[0]


def seed():
    now = int(time.time()*1000)
    texts = [('user', '必须保留岚桥沿岸的步行路线。WalkBook 中有集合点。'), ('assistant','已经记下集合点。')]
    texts.extend(('user' if i%2 == 0 else 'assistant', '旅行计划，第 ' + str(i) + ' 条。') for i in range(14))
    texts.extend([('user','临时口令为 '+ 'copper' + 'moon。'), ('assistant','已了解。')])
    texts.extend([('user', '书签 local-' + 'fixture 用于检查本地筛选。'), ('assistant', '已了解。')])
    session = {'id':'walk-log','title':'旅行归档','createdAt':now-60000,'updatedAt':now-1000,
               'messages':[{'role':role,'text':msg,'at':now-60000+i*1000} for i,(role,msg) in enumerate(texts)]}
    extra = {'id':'search-cleanup','title':'临时便签','createdAt':now,'updatedAt':now,
             'messages':[{'role':role,'text':msg,'at':now+i} for i,(role,msg) in enumerate([
                 ('user','请填写本次口令。'), ('user','moss'+'leaf'), ('assistant','向日葵待删除。'), ('user','银杏待清空。')])]}
    thread = {'version':2,'activeSessionId':session['id'],'sessions':[session,extra]}
    def note(id, key, value, project, age=0):
        return {'id':id,'key':key,'value':value,'kind':'fact','scope':'project','project':project,'createdAt':now-200*86400000,
                'updatedAt':now-age*86400000,'enabled':True,'pinned':False,'revision':1}
    notes = [note('north','集合点','北门','春游手册'),note('north-copy','集合点','北门','春游手册',1),note('south','集合点','南门','春游手册',2),
             note('old','旧车次','周一发车','春游手册',190),note('other','集合点','保留原值','冬季手册')]
    shell('run-as', package, 'mkdir', '-p', 'files/agent-workspace')
    put('files/storage-manifest.json', json.dumps({'schemaVersion':2}).encode())
    put('files/agent-thread.json',json.dumps(thread,ensure_ascii=False).encode())
    put('files/agent-memory.json',json.dumps({'version':2,'entries':notes},ensure_ascii=False).encode())
    put('files/agent-workspace/坏包.pptx', b'incomplete office package')


def listener():
    return next((s for s in psutil.net_connections('tcp') if s.status == psutil.CONN_LISTEN and s.laddr.port == port), None)


def model(start):
    sock = listener()
    if sock:
        proc = psutil.Process(sock.pid)
        assert sock.laddr.ip == '127.0.0.1' and str(script) in proc.cmdline() and str(archive) in proc.cmdline()
        if not start:
            proc.terminate(); proc.wait(10)
    elif start:
        subprocess.Popen([shutil.which('node'),str(script),str(archive)],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                         creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    for _ in range(25):
        if bool(listener()) == start: break
        time.sleep(.2)
    assert bool(listener()) == start
    save('host-model-' + ('start' if start else 'stop') + '.json', {'port':port,'listening':start})


op = sys.argv[1]
if op == 'before':
    s = state(); assert not s['reverse'] and not s['package']; save('before.json', s)
elif op == 'prepare':
    assert not device('reverse', '--list').strip()
    save('persona-before.json', {'stamp':persona_stamp()})
    seed(); model(True); device('reverse','tcp:'+str(port),'tcp:'+str(port))
elif op == 'motion':
    changed = {}
    for key in ['animator_duration_scale','transition_animation_scale']:
        shell('settings','put','global',key,'0')
        changed[key] = shell('settings','get','global',key)
    assert set(changed.values()) == {'0'}
    save('reduce-motion.json',changed)
elif op == 'restore':
    previous = json.loads((archive/'before.json').read_text(encoding='utf8'))
    for scope, key in managed['settings']:
        value = previous['settings'][key]
        if shell('settings','get',scope,key) != value:
            if value == 'null': shell('settings','delete',scope,key)
            else: shell('settings','put',scope,key,value)
    if 'tcp:'+str(port) in device('reverse','--list').decode(): device('reverse','--remove','tcp:'+str(port))
    model(False)
elif op == 'after':
    s = state(); save('after.json', s); assert s == json.loads((archive/'before.json').read_text(encoding='utf8'))
elif op == 'audit':
    def private(path): return device('exec-out','run-as',package,'cat','files/'+path)
    thread = json.loads(private('agent-thread.json')); legacy = next(x for x in thread['sessions'] if x['id']=='walk-log')
    quote = '必须保留岚桥沿岸的步行路线。'; mem = json.loads(private('agent-memory.json'))['entries']
    names = shell('run-as',package,'ls','files/agent-workspace').splitlines()
    out = {'archived':len(legacy['archived']),'exactQuote':('› '+quote) in legacy['compactedSummary'],
           'unrelatedProject':[(r['key'],r['value'],r['revision']) for r in mem if r.get('project')=='冬季手册'],
           'invalidPublished':[n for n in names if n in ['空白.xlsx','不应生成.pptx','关闭.docx']],'files':names}
    import hashlib, io, zipfile
    from xml.etree import ElementTree
    out['persona'] = persona_stamp()
    assert out['persona'] == json.loads((archive/'persona-before.json').read_text())['stamp']
    docs = archive / 'documents'; docs.mkdir(exist_ok=True)
    out['documents'] = []
    for name in [prefix+'.'+ext for prefix in ['春游','调整'] for ext in ['docx','pptx','xlsx']]:
        content = private('agent-workspace/' + name)
        with zipfile.ZipFile(io.BytesIO(content)) as z:
            assert z.testzip() is None
            parts = [n for n in z.namelist() if n.endswith('.xml')]
            values = [node.text for part in parts for node in ElementTree.fromstring(z.read(part)).iter() if node.tag.endswith('}t') and node.text]
            assert any(('周日' if name.startswith('调整') else '周六') in value for value in values)
        (docs / name).write_bytes(content)
        out['documents'].append({'name':name,'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()})
    # Use the same FTS4 engine as the app. Only aggregate counts leave the emulator.
    terms = {'chinese':'岚桥', 'englishInfix':'alkb', 'artifact':'调整.xlsx',
             'credential':'copper'+'moon', 'credentialReply':'moss'+'leaf', 'savedKeyFragment':'local-fixt'}
    queries = ['SELECT count(*) FROM words']
    for term in terms.values():
        phrase = ' '.join('u'+format(ord(ch),'x') for ch in term.lower())
        queries.append(f'''SELECT count(*) FROM words WHERE words MATCH '"{phrase}"' ''')
    sql = '.bail on\n' + ';\n'.join(queries) + ';\n'
    counts = device('shell','-T','run-as',package,'sqlite3','-batch','-readonly','databases/chat-index.db',
                    data=sql.encode('ascii')).decode('ascii').splitlines()
    assert len(counts) == len(queries)
    out['fts'] = dict(zip(['rows', *terms], map(int, counts)))
    assert all(out['fts'][k] for k in ['chinese', 'englishInfix', 'artifact'])
    assert not any(out['fts'][k] for k in ['credential', 'credentialReply', 'savedKeyFragment'])
    save('storage-audit.json',out); assert out['exactQuote'] and not out['invalidPublished'] and len(out['unrelatedProject']) == 1
else: raise ValueError(op)
