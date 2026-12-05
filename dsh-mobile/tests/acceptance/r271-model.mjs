import http from 'node:http';
import { appendFileSync } from 'node:fs';

// All findings used to compose the document must come back in real tool receipts.
const sources = { A: ['com.rurea.guides.trail', '山径手册'], B: ['com.rurea.guides.coast', '海岸手册'] };
const sessions = new Map();
const evidence = process.argv[2];
let sequence = 0;
let releaseLoss;
const log = value => {
  const row = process.argv.includes('--counts-only') ? {mode:value.mode, index:value.index, tool:value.tool, error:Boolean(value.error)} : value;
  appendFileSync(evidence, JSON.stringify(row) + '\n');
};
const open = key => ({ name: 'phone_open', args: { package: sources[key][0] } });
function route(key, item, ambiguous = false) {
  const [pkg, source] = sources[key];
  const rule = { name: '采集攻略', startCondition: source, target: '查看', resourceId: pkg + ':id/entry',
    context: ambiguous ? '' : '{{item}}', postCheck: '采集完成 {{item}}', idempotencyCheck: '已收录 {{item}}',
    retryCondition: '可采集 {{item}}', stopCondition: '需要人工核验', evidenceId: pkg + ':id/body' };
  return { name: 'phone_do_steps', args: { route: { package: pkg, source, item }, steps: [{ tool: 'phone_tap', rule }] } };
}
function collect(key, sample) {
  const template = route(key, '{{item}}');
  if (sample) {
    template.args.steps[0].rule = '查攻略·' + sample.slice(0, 5) + '·' + (key === 'A' ? 1 : 2);
    template.args.route.value = '查看详情';
  }
  return { name: 'do_each', args: { items: [1, 2, 3].map(i => key + i), instruction: { tool: template.name, arguments: template.args } } };
}
function document(mode, items, sample) {
  if (items.size !== 6) throw Error('Expected six observed entries, got ' + items.size);
  return { name: 'doc_create_word', args: { path: '攻略-' + mode + '-' + sample + '.docx', title: '山径与海岸攻略',
    blocks: [...items.values()].map(row => ({ type: 'paragraph', text: row.item + ' · ' + row.evidence + ' 出处：' + row.source })) } };
}
async function reply(messages) {
  const users = messages.filter(m => m.role === 'user').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
  const tag = users.join(' ').match(/R271-(normal|dynamic|ambiguous|overlay|fake|stagnant|resume|sensitive|loss)\b/g)?.at(-1);
  if (!tag) throw Error('Missing test scenario');
  const mode = tag.slice(5);
  const state = sessions.get(tag) ?? { index: 0, items: new Map(), steered: false, sample: users.join(' ').match(/样本 ([a-f0-9]{8})/)?.[1] };
  sessions.set(tag, state);
  const latest = messages.filter(m => m.role === 'tool').at(-1)?.content ?? '';
  for (const message of messages.filter(m => m.role === 'tool')) {
    try {
      const start = message.content.indexOf('{');
      const receipt = JSON.parse(message.content.slice(start));
      for (const row of receipt.entries ?? []) if (row.completed && row.evidence) state.items.set(row.source + '/' + row.item, row);
    } catch { /* A screen or a paused tool may return a text receipt. */ }
  }
  if (mode === 'resume' && !state.steered && users.some(text => text.includes('从第五条继续'))) {
    state.steered = true; state.index = 0;
  }
  const index = state.index++;
  let action;
  if (mode === 'loss') {
    if (index === 0) action = open('A');
    else if (index === 1) {
      await new Promise(resolve => { releaseLoss = resolve; });
      releaseLoss = undefined; action = route('A', 'A1');
    }
  } else if (['overlay', 'fake', 'ambiguous', 'stagnant', 'sensitive'].includes(mode)) {
    if (index === 0) action = open('A');
    else if (index === 1 && mode === 'stagnant') action = { name: 'phone_screen', args: {} };
    else if (index === 2 && mode === 'stagnant') {
      const screen = JSON.parse(latest.slice(latest.indexOf('{')));
      const id = screen.elements.find(e => e.text === '查看' || e.desc === 'A1' || e.description === 'A1')?.id;
      if (!id) throw Error('No current fixture button');
      action = { name: 'phone_do_steps', args: { steps: Array.from({ length: 3 }, () => ({ tool: 'phone_tap', arguments: { element: id } })) } };
    } else if (index === 1) action = route('A', 'A1', mode === 'ambiguous');
  } else {
    const demo = mode === 'dynamic' ? state.sample : undefined;
    const steps = state.steered ? [collect('A'), collect('B')] : [open('A'), collect('A', demo), open('B'), collect('B', demo)];
    action = steps[index];
    if (!action && index < steps.length + 2) action = document(mode, state.items, state.sample);
  }
  log({ mode, index, steered: state.steered, tool: action?.name, observed: [...state.items.values()], latest: latest.slice(0, 4200) });
  return action ?? '已核对任务记录。';
}

http.createServer(async (req, res) => {
  if (req.url === '/loss-ready') return res.end(releaseLoss ? 'ready' : 'waiting');
  if (req.url === '/loss-release') { releaseLoss?.(); return res.end('ok'); }
  if (req.url === '/reset') { sessions.clear(); return res.end('ok'); }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); const action = await reply(body.messages);
    const delta = typeof action === 'string' ? { content: action } : { tool_calls: [{ index: 0, id: 'guide-' + ++sequence,
      type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args) } }] };
    const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\ndata: [DONE]\n\n');
    } else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...delta }, finish_reason }] }));
  } catch (error) { log({ error: String(error) }); res.writeHead(500).end(String(error)); }
}).listen(29711, '127.0.0.1');
