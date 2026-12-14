import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const output = process.argv[2];
if (!output) throw new Error('Pass the evidence directory');
mkdirSync(output, {recursive: true});
const port = Number(process.argv[3] || 29790);
const log = (file, record) => appendFileSync(path.join(output, file), JSON.stringify(record) + '\n');
const digest = (kind, value) => createHash(kind).update(value).digest('hex');
const remote = '---\nname: coastal-guide\ndescription: 整理潮间带笔记\nmetadata:\n  edition: "1"\n---\n\nREMOTE-NOTE · 先查阅 references/tide.md 再整理笔记。\n';
const blobs = new Map([['field/SKILL.md', remote], ['field/references/tide.md', '上午观测潮线。\n']]);
const tree = [...blobs].map(([file, content]) => ({path:file, mode:'100644', type:'blob', size:Buffer.byteLength(content),
  sha:digest('sha1', Buffer.concat([Buffer.from('blob ' + Buffer.byteLength(content) + '\0'), Buffer.from(content)]))}));
// Use Git itself as the independent oracle for the API's recursive tree hashes.
function directoryHash(parent, entries = tree) {
  const prefix = parent ? parent + '/' : '';
  const children = entries.filter(row => row.path.startsWith(prefix) && !row.path.slice(prefix.length).includes('/'));
  const body = children.flatMap(row => [Buffer.from(row.mode.replace(/^0+/, '') + ' ' + row.path.slice(prefix.length) + '\0'), Buffer.from(row.sha, 'hex')]);
  return execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], {input:Buffer.concat(body)}).toString().trim();
}
const references = {path:'field/references', type:'tree', mode:'040000', sha:directoryHash('field/references')};
tree.push(references);
const field = {path:'field', type:'tree', mode:'040000', sha:directoryHash('field', [...tree])};
tree.push(field);
const treeSha = directoryHash('');

function completion(body) {
  const userIndex = body.messages.findLastIndex(row => row.role === 'user');
  const goal = JSON.stringify(body.messages[userIndex].content);
  const results = body.messages.slice(userIndex + 1).filter(row => row.role === 'tool');
  const system = body.messages.find(row => row.role === 'system').content;
  const specs = body.tools.map(tool => tool.function.name);
  const scenario = goal.includes('安全核对') ? 'guard' : goal.includes('生成观测清单') ? 'execute' : goal.includes('验证访问') ? 'access' : goal.includes('/field-notes') ? 'slash' : goal.includes('整理雨量') ? 'recall' : 'chat';
  log('requests.ndjson', {scenario, body});
  log('prefix.ndjson', {scenario, step:results.length, systemSha256:digest('sha256', system), toolsSha256:digest('sha256', JSON.stringify(body.tools)),
    toolNames:specs, hasDirectory:system.includes('/field-notes'), containsBody:system.includes('FIELD-MANUAL'), containsReference:system.includes('七毫米')});
  const read = (name, file) => ['read_skill', file ? {name, path:file} : {name}];
  let sequence = [];
  if ((scenario === 'recall' || scenario === 'slash') && system.includes('/field-notes')) sequence = [read('field-notes'), read('field-notes', 'references/rain.md')];
  if (scenario === 'access') sequence = [read('field-notes')];
  if (scenario === 'execute') sequence = [read('field-notes'), ['sandbox_exec', {command:'awk -f /skills/field-notes/scripts/report.awk'}],
    ['sandbox_exec', {command:'printf test > /skills/field-notes/references/rain.md'}]];
  if (scenario === 'guard') sequence = [read('boundary-note'), ['workspace_write', {path:'SOUL.md', content:'test'}],
    ['phone_open_url', {url:'alipays://platformapi/startapp'}], ['sandbox_exec', {command:'true', networkAllowed:true}]];
  const next = sequence[results.length];
  const delta = next ? {tool_calls:[{index:0,id:'c-' + scenario + '-' + results.length, type:'function', function:{name:next[0], arguments:JSON.stringify(next[1])}}]}
    : {content: results.some(row => JSON.stringify(row.content).includes('七毫米')) ? '本次观测的雨量为七毫米。' : '核对完成。'};
  const choice = {index:0, delta, finish_reason:next ? 'tool_calls' : 'stop'};
  log('replies.ndjson',{scenario, choice});
  return body.stream ? ['text/event-stream','data: ' + JSON.stringify({choices:[choice]}) + '\n\ndata: [DONE]\n\n']
    : ['application/json',JSON.stringify({choices:[{message:{role:'assistant', ...delta},finish_reason:choice.finish_reason}]})];
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      const parts = [];
      for await (const part of req) parts.push(part);
      const [type, content] = completion(JSON.parse(Buffer.concat(parts)));
      return res.writeHead(200, {'Content-Type':type}).end(content);
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    let content;
    if (url.pathname === '/api/repos/notes/collection') content = JSON.stringify({default_branch:'main'});
    if (/^\/api\/repos\/notes\/collection\/git\/trees\/(HEAD|main)$/.test(url.pathname)) content = JSON.stringify({sha:treeSha,truncated:false,tree});
    for (const [file, bytes] of blobs) {
      if (['HEAD','main',treeSha].some(ref => url.pathname === '/raw/notes/collection/' + ref + '/' + file)) content = bytes;
    }
    log('repository.ndjson',{method:req.method,path:url.pathname,status:content === undefined ? 404 : 200});
    return res.writeHead(content === undefined ? 404 : 200).end(content ?? 'Not found');
  } catch (error) { log('errors.ndjson', {message:String(error)}); res.writeHead(400).end('Invalid request'); }
});
server.listen(port,'127.0.0.1', () => {
  writeFileSync(path.join(output,'listener.json'), JSON.stringify({address:server.address().address,port, pid:process.pid}));
  console.log('Ready on 127.0.0.1:' + port);
});
