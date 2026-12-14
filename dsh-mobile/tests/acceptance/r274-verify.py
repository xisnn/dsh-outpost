"""Validate live request schemas, tool responses and all preview image bytes from the isolated run."""
import json
import hashlib
import sys
from collections import defaultdict
from pathlib import Path
from PIL import Image

archive = Path(__file__).resolve().parents[3] / '_test-artifacts/r274-packs-fts-memory-office-check'
events = [json.loads(row) for row in (archive / 'protocol.jsonl').read_text(encoding='utf8').splitlines()]
assert not [e for e in events if e['event'] in ('failure','stubError')]
assert any(e['event']=='complete' for e in events)
requests = defaultdict(list)
order = {}
for row in events:
    if row['event'] == 'model':
        requests[row['scenario']].append(row)
        if 'names' in row: order[row['schema']] = row['names']


def names(request): return order[request['schema']]


def receipts(scenario):
    return {item['id']: item['result'] for req in requests[scenario] for item in req['received']}


def save(name, value):
    (archive / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


base = requests['catalog'][0]
resident = requests['always'][0]
assert names(base) == sorted(names(base)) and names(resident)[:base['count']] == names(base)
assert all(not n.startswith(('doc_','phone_','sandbox_','miniapp_','browser_','mcp__')) for n in names(base))
added = names(requests['word'][1])[base['count']:]
assert added == sorted(added) and all(n.startswith('doc_') for n in added)
assert names(requests['word'][0]) == names(base) == names(requests['word'][1])[:base['count']]
assert names(requests['drop'][-1]) == names(base) and 'Dropped office' in receipts('drop')['drop0']
assert requests['drop'][-1]['schema'] == base['schema']
assert all(receipts('off')[key].startswith('DENIED: PACK_OFF') for key in ['off0','off1'])
assert all(names(req) == names(base) for req in requests['off'])
assert len(requests['summary']) >= 2 and any(req.get('preservesQuote') for req in requests['note'])
metric = {k:{field:r[field] for field in ['count','chars','estimatedTokens','schema']} for k,r in [('always',resident),('catalog',base)]}
count_tokens = '--tokens' in sys.argv
if count_tokens:
    import tiktoken
    encoding = tiktoken.get_encoding('cl100k_base')
previous_path = archive / 'schema-size.json'
previous = json.loads(previous_path.read_text(encoding='utf8')) if previous_path.exists() else {}
reuse_tokens = previous.get('tokenizer') and all(
    previous.get(mode, {}).get('schema') == item['schema'] and 'tokens' in previous[mode]
    for mode, item in metric.items())
definitions = {}
for mode, item in metric.items():
    data = (archive / 'schemas' / (mode + '.json')).read_bytes()
    assert hashlib.sha256(data).hexdigest() == item['schema']
    definitions[mode] = json.loads(data)
    if count_tokens:
        item['tokens'] = len(encoding.encode_ordinary(data.decode('utf8')))
    elif reuse_tokens:
        item['tokens'] = previous[mode]['tokens']
assert definitions['always'][:base['count']] == definitions['catalog']
fields = [key for key in metric['always'] if key != 'schema']
metric['reductionPercent'] = {key:round(100*(1-metric['catalog'][key]/metric['always'][key]),2) for key in fields}
if 'tokens' in metric['always']: metric['tokenizer'] = 'cl100k_base' if count_tokens else previous['tokenizer']
metric['estimator'] = 'ceil(0.72 × UTF-16 units at or above U+2E80 + 0.28 × remaining UTF-16 units)'
metric['appendOrder'] = added
save('schema-size.json',metric)

outputs = next(e['data'] for e in events if e['event']=='library')
assert len(outputs)==6 and all(doc['pageCount']==2 and '排版自检' in doc['summary'] for doc in outputs)
expected = {prefix+'.'+ext for prefix in ['春游','调整'] for ext in ['docx','xlsx','pptx']}
assert {row['name'] for row in outputs} == expected
pages = [e['data'] for e in events if e['event']=='page']
assert {(p['path'],p['page']) for p in pages} == {(path,page) for path in expected for page in [1,2]}
for item in pages:
    with Image.open(archive / 'previews' / (item['path'] + '-' + str(item['page']) + '.jpg')) as image:
        assert image.format=='JPEG' and max(image.size)<=960 and item['ink']>0
        gray=image.convert('L'); lo,hi=gray.getextrema(); assert hi-lo>16
        item['width'],item['height']=image.size
neg = receipts('negative')
assert '空白' in neg['negative0'] and '损坏' in neg['negative1'] and 'relativePath' not in neg['negative2']
for tag in ['word','sheet','slides','edit']:
    assert requests[tag][-1]['images']>=1
save('office-checks.json',{'outputs':outputs,'pages':pages,'rejected':neg})
memory = next(e['data'] for e in events if e['event']=='memory')
assert sorted(memory['pendingAfterRestore']) == sorted(memory['preview']['pending'])
assert memory['applied']['canUndo'] and not memory['restored']['canUndo']
save('memory-review.json',memory)
print('Validated both chat schemas, mount/drop/off, quote retention, memory restore, six documents and twelve JPEG pages.')
