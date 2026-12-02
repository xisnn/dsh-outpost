import http from 'node:http';

const events = [];
const server = http.createServer(async (req, res) => {
  if (req.url === '/evidence') return res.end(JSON.stringify(events, null, 2));
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const messages = body.messages.slice(body.messages.findLastIndex(m => m.role === 'user'));
  const goal = JSON.stringify(messages[0]?.content);
  const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
  const receipts = messages.filter(m => m.role === 'tool').map(m => m.content);
  const markers = ['GLOBAL_R236','ONLY_A_R236'].filter(v => system.includes(v));
  events.push({at: Date.now(), goal, markers, receipts});
  let delta;
  if (!receipts.length && /R236-(Diff|Soul)/.test(goal)) {
    const args = goal.includes('Diff') ? {path:'周报.md', content:'# 周报\n截止日：周五\n负责人：小林\n'} : {path:'SOUL.md',content:'fixture'};
    const pcWrite = body.tools?.find(t => t.function?.name.endsWith('_pc_write_file'))?.function.name;
    const name = goal.includes('Diff') && pcWrite ? pcWrite : 'workspace_write';
    delta = {tool_calls:[{index:0,id:'write_'+events.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    events.at(-1).requestedTool = name;
  } else {
    delta = {content: goal.includes('Memory') ? '模型收到 · '+markers.join(' / ') : receipts.length ? '工具回执 · '+receipts.join(' / ') : '例行核查完成。'};
  }
  const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
  res.writeHead(200, {'content-type': body.stream ? 'text/event-stream' : 'application/json'});
  res.end(body.stream ? 'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\ndata: [DONE]\n\n' : JSON.stringify({choices:[{message:{role:'assistant',...delta},finish_reason}]}));
});
server.listen(29236,'127.0.0.1');
