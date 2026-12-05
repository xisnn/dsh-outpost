"""Compare byte ranges in the original request bodies and reconcile returned token counts."""
import csv
import gzip
import hashlib
import json
import re
import statistics
from pathlib import Path

archive = Path(__file__).resolve().parents[3] / '_test-artifacts/r276-perf-cache-slim'
providers = ('chat', 'responses', 'claude', 'deepseek', 'gemini')
decoder = json.JSONDecoder()


def sha(text):
    return hashlib.sha256(text.encode('utf8')).hexdigest()


def spans(text, start, object_fields=False):
    pos = start + 1
    children = {}
    while True:
        while text[pos].isspace():
            pos += 1
        if text[pos] in ']}':
            return children
        key = len(children)
        if object_fields:
            key, pos = decoder.raw_decode(text, pos)
            pos = text.index(':', pos) + 1
            while text[pos].isspace():
                pos += 1
        _, end = decoder.raw_decode(text, pos)
        children[key] = (pos, end)
        pos = end
        while text[pos].isspace():
            pos += 1
        if text[pos] == ',':
            pos += 1


class Request:
    def __init__(self, path):
        self.raw = gzip.decompress(path.read_bytes()).decode('utf8')
        fields = spans(self.raw, 0, True)
        self.body = json.loads(self.raw)
        history = next(k for k in ('messages', 'contents', 'input') if k in fields)
        self.history = list(spans(self.raw, fields[history][0]).values())
        self.messages = self.body[history]
        system = next((fields[k] for k in ('system', 'instructions', 'systemInstruction') if k in fields), None)
        self.system = self.raw[slice(*(system or self.history[0]))]
        self.tools = self.raw[slice(*fields['tools'])] if 'tools' in fields else ''

    def prefix(self, count):
        if count > len(self.history):
            return None
        return sha(self.raw[:self.history[count - 1][1]])

    def last_note(self, provider):
        for message in reversed(self.messages):
            content = None
            if message.get('role') == 'tool':
                content = message['content']
            elif message.get('type') == 'function_call_output':
                content = message['output']
            elif provider == 'claude':
                content = next((b['content'] for b in reversed(message.get('content', []))
                                if isinstance(b, dict) and b.get('type') == 'tool_result'), None)
            elif provider == 'gemini':
                content = next((b['functionResponse']['response']['content'] for b in reversed(message.get('parts', []))
                                if 'functionResponse' in b), None)
            if isinstance(content, str):
                match = re.match(r'第\s*(\d+)\s*段', content)
                return int(match[1]) if match else None
        return None

    def breakpoints(self):
        def walk(obj, path):
            if isinstance(obj, dict):
                for k, v in obj.items():
                    if k == 'cache_control':
                        assert v == {'type': 'ephemeral'}
                        yield path + '.' + k
                    else:
                        yield from walk(v, path + '.' + k)
            if isinstance(obj, list):
                for i, child in enumerate(obj):
                    yield from walk(child, f'{path}[{i}]')
        return list(walk(self.body, '$'))


def compare(first, second):
    count = len(first.history)
    left, right = first.prefix(count), second.prefix(count)
    return dict(historyCount=count, before=left, after=right, same=left == right,
                system=[sha(first.system), sha(second.system)], tools=[sha(first.tools), sha(second.tools)])


def response_usage(path, provider):
    raw = gzip.decompress(path.read_bytes()).decode('utf8')
    if raw.startswith('{'):
        events = [json.loads(raw)]
    else:
        events = [json.loads(l[6:]) for l in raw.splitlines() if l.startswith('data: {')]
    if provider == 'claude':
        u = {}
        for event in events:
            u.update(event.get('message', {}).get('usage', {}))
            u.update(event.get('usage', {}))
        read, created = u['cache_read_input_tokens'], u['cache_creation_input_tokens']
        return [u['input_tokens'] + read + created, read, created]
    if provider == 'gemini':
        u = events[-1]['usageMetadata']
        return [u['promptTokenCount'], u['cachedContentTokenCount'], 0]
    u = next(e['usage'] for e in reversed(events) if e.get('usage'))
    if provider == 'responses':
        return [u['input_tokens'], u['input_tokens_details']['cached_tokens'], 0]
    read = u['prompt_cache_hit_tokens'] if provider == 'deepseek' else u['prompt_tokens_details']['cached_tokens']
    return [u['prompt_tokens'], read, 0]


def protocol(phase):
    path = archive / phase
    result = {}
    for provider in providers:
        row = result[provider] = {}
        for group in ('runtime', 'corpus', 'journey'):
            wire = path / 'wire'
            if group == 'journey' and phase == 'baseline':
                wire = path / 'journey/wire'
            bodies = sorted(wire.glob(f'{provider}-{group}-*.request.gz'))
            expected = {'runtime': (2, 3) if provider == 'chat' else (2,), 'corpus': (15,), 'journey': (34,)}
            assert len(bodies) in expected[group], (phase, provider, group, len(bodies))
            messages = [Request(f) for f in bodies]
            adjacent = [compare(a, b) for a, b in zip(messages, messages[1:])]
            counts = [response_usage(f.with_name(f.name.replace('.request.', '.response.')), provider) for f in bodies]
            totals = list(map(sum, zip(*counts)))
            info = row[group] = dict(adjacent=adjacent, hashes=[sha(m.raw) for m in messages], returnedTotals=totals,
                                    prefixMatches=sum(1 for pair in adjacent if pair['same']),
                                    keys=sorted(set(m.body['prompt_cache_key'] for m in messages if 'prompt_cache_key' in m.body)),
                                    breakpoints=[m.breakpoints() for m in messages] if provider == 'claude' else [])
            if group == 'corpus':
                info['wrapFirstRequest'] = next((i+1 for i,m in enumerate(messages) if 'collection wrap-up budget is active' in m.raw), None)
                info['changedAt'] = [i+2 for i, pair in enumerate(adjacent) if not pair['same']]
                info['quoteRetained'] = all('必须保留清晨步行这句原话。' in m.raw for m in messages)
            else:
                info['minuteLabels'] = [re.findall(r'Current local time: (.{0,35}?\d{2}:\d{2})', m.raw)[-1] for m in messages[:2]]
                assert info['minuteLabels'][0] != info['minuteLabels'][1]
            if group == 'journey':
                info['synthesis'] = 'Maximum tool step budget' in messages[-1].raw and not messages[-1].tools
                info['quoteRetained'] = all('必须保留清晨步行这句原话。' in m.raw for m in messages)
                assert info['synthesis']
            if group in ('corpus', 'journey'):
                count = 14 if group == 'corpus' else 32
                info['notesRead'] = [m.last_note(provider) for m in messages[-count:]]
                assert info['notesRead'] == list(range(1, count + 1)), (phase, provider, group, info['notesRead'])
        if phase == 'candidate':
            for group in ('runtime', 'journey'):
                session = json.loads((path / ('sessions.json' if group == 'runtime' else 'journey.json')).read_text('utf8'))[provider]['session']
                actual = next(u for u in json.loads((path/'usage-db.json').read_text('utf8')) if u['session'] == session)
                assert [actual[k] for k in ('measured','reads','created')] == row[group]['returnedTotals'], (provider, group, actual)
                row[group]['sqlite'] = actual
    return result


def paired_turns(phase):
    wire = archive/phase/'paired/wire'
    routes = []
    for path in sorted(wire.glob('chat-runtime-*.request.gz')):
        content = Request(path).messages[-1]['content']
        match = re.search(r'第 (\d+) 段的步道怎么走？', content)
        if match:
            routes.append(int(match[1]))
    assert routes == list(range(1, 17)), (phase, routes)
    return routes


def performance(phase, paired=False):
    path = archive / phase / ('paired' if paired else '')
    launches = json.loads((path/'cold.json').read_text('utf8'))
    times = [v['ms'] for v in launches if v['cold'] and not v['warmup']]
    assert len(times) == 7
    result = dict(cold=dict(samples=times, median=statistics.median(times), min=min(times), max=max(times)),
                  size=json.loads((archive/phase/'size.json').read_text('utf8')), pssKiB={}, frames={})
    if paired:
        result['routeTurns'] = paired_turns(phase)
        streams = [json.loads(line) for line in (path/'wire.jsonl').read_text('utf8').splitlines() if 'streamChunks' in line]
        assert len(streams) == 1 and streams[0]['streamChunks'] == 90
        result['streamChunks'] = streams[0]['streamChunks']
    for p in sorted(path.glob('mem-*.txt')):
        result['pssKiB'][p.stem[4:]] = int(re.search(r'TOTAL PSS:\s*(\d+)',p.read_text('utf8'))[1])
    for p in sorted(path.glob('gfx-*.txt')):
        text = p.read_text('utf8')
        raw = text.split('---PROFILEDATA---')[1].strip().splitlines()
        frame_times = [int(row['IntendedVsync']) for row in csv.DictReader(l for l in raw if l.strip()) if row['Flags']=='0']
        frames = result['frames'][p.stem[4:]] = dict(total=int(re.search(r'Total frames rendered: (\d+)', text)[1]),
            janky=int(re.search(r'Janky frames: (\d+)',text)[1]), tailSamples=len(frame_times),
            tailFps=round((len(frame_times)-1)*1e9/(frame_times[-1]-frame_times[0]),2) if len(frame_times) > 1 else None)
        frames['jankPercent'] = round(100*frames['janky']/frames['total'],2)
        for quantile in (50,90,95,99):
            frames['p'+str(quantile)+'Ms'] = int(re.search(str(quantile)+r'th percentile: (\d+)ms',text)[1])
    return result


if __name__ == '__main__':
    for phase in ('baseline', 'candidate'):
        summaries = [('protocol', protocol(phase)), ('paired/performance', performance(phase, paired=True))]
        if (archive/phase/'cold.json').is_file():
            summaries.append(('performance', performance(phase)))
        for name, result in summaries:
            (archive / phase / (name + '.json')).write_text(json.dumps(result, indent=2, ensure_ascii=False)+'\n', encoding='utf8')
