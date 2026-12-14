import http from 'node:http';
import { pathToFileURL } from 'node:url';
export const port = 28919;
const batch = (...steps) => ({ name: 'phone_do_steps', args: {steps} });
const wait = (expect) => ({tool:'phone_wait_for', expect, timeoutSeconds:15});
const tap = element => ({tool:'phone_tap', arguments:{element}});

export function action(messages) {
  const user = messages.findLast(m => m.role === 'user')?.content;
  const results = messages.filter(m => m.role === 'tool');
  const latest = results.at(-1)?.content ?? '';
  if (user === 'R19 OCR') return results.length ? 'OCR done' : {name:'phone_screen',args:{}};
  if (user === 'R19 network') return {stream:'Working fragment Bearer syntheticFixtureCredential'};
  if (user === 'R19 queued') return 'Queued task finished';
  if (user === 'R19 adjust') return 'Adjusted task finished';
  if (user === 'R19 continue') return JSON.stringify(messages).includes('已确认对外发送或写入') ? 'Resume point received' : 'Missing resume point';
  if (!results.length) return {name:'phone_screen',args:{}};
  if (results.length > 1) return 'Batch finished';
  if (user === 'R19 stop' || user === 'R19 steer' || user === 'R19 blocked') return batch(wait('Ready'),wait('Never appears'),wait('Ready'));
  const start = latest.indexOf('{'), end = latest.lastIndexOf('}');
  const screen = JSON.parse(latest.slice(start,end + 1));
  const id = label => screen.elements.find(e => e.text.toLowerCase() === label)?.id;
  if (user === 'R19 payment') return batch(wait('Ready'),tap(id('pay')),tap(id('next')));
  if (user === 'R19 batch') return batch({...tap(id('next')),expect:'Loaded'}, {...wait('Loaded'),wait_stable:true});
  throw new Error('Unexpected fixture goal');
}

export function serve(onReply = () => {}) {
  let seq = 0;
  return http.createServer(async (req,res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return; }
    try {
      let body = ''; for await (const chunk of req) body += chunk;
      const messages = JSON.parse(body).messages;
      const reply = action(messages);
      onReply(messages.findLast(m => m.role === 'user')?.content, reply?.name ?? 'text');
      res.writeHead(200, {'Content-Type':'text/event-stream', 'Cache-Control':'no-cache', 'Connection':'close'});
      const delta = reply.name ? { tool_calls:[{index:0,id:'r19-'+(++seq),type:'function',function:{name:reply.name,arguments:JSON.stringify(reply.args)}}] } : {content: reply.stream ?? reply};
      res.write('data: '+JSON.stringify({choices:[{index:0,delta}]})+'\n\n');
      if (reply.stream) { const timer = setTimeout(() => res.end('data: [DONE]\n\n'), 90000); res.once('close',() => clearTimeout(timer)); }
      else res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:reply.name?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
    } catch (error) { res.writeHead(500).end(String(error)); }
  }).listen(port,'127.0.0.1');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serve();
