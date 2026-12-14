import http from 'node:http';
import {appendFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const out = process.argv[2];
const log = row => appendFileSync(join(out,'protocol.jsonl'), JSON.stringify({at:Date.now(),...row})+'\n');
const stage = () => {try {return readFileSync(join(out,'stage.txt'),'utf8').trim();} catch {return 'setup';}};
let calls = 0;
http.createServer(async (req,res) => {
  try {
    if (req.url === '/stage' && req.method === 'GET') return res.end(stage());
    if (req.url === '/manifest' && req.method === 'GET') return res.end(readFileSync(join(out,'pack.json')));
    if (req.url === '/count' && req.method === 'GET') return res.end(String(calls));
    if (req.method !== 'POST') return res.writeHead(405).end();
    const parts=[]; for await(const part of req) parts.push(part);
    const body=JSON.parse(Buffer.concat(parts));
    if (req.url === '/receipt') {log({event:'device',...body}); return res.end('ok');}
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    calls++;
    const msgs=body.messages; const system=String(msgs[0].content); const lastUser=msgs.findLast(m=>m.role==='user');
    const goal=String(lastUser?.content); const all=JSON.stringify(msgs);
    const heart=system.includes('UNATTENDED。仅用一句');
    const scenario=heart?'heart':goal.includes('整理工作清单')?'child':goal.includes('验证人格文件边界')?'soul':goal.includes('检查授权目录')?'tree':goal.includes('检查私仓挂载')?'sandbox':goal.includes('午后路线')?'recall':'chat';
    const recent=msgs.slice(msgs.lastIndexOf(lastUser)+1);const tools=recent.filter(m=>m.role==='tool');
    let call;
    if (!tools.length && scenario==='soul') call=['workspace_write',{path:'SOUL.md',content:'rejected'}];
    if (!tools.length && scenario==='child') call=['workspace_write',{path:'交接清单.md',content:'南门集合，准备两杯清茶。'}];
    if (scenario==='tree') call=[['directory_write',{path:'验收记录.md',text:'今天在南门集合。'}],['directory_read',{path:'验收记录.md'}]][tools.length];
    if (scenario === 'sandbox') {
      const run = /^sandbox(?:\/(\d+))?$/.exec(stage());
      if (!run) throw Error('Missing sandbox run number');
      const proof = 'proof-' + (run[1] ?? '1');
      const command = 'pwd && cat 同名.md && echo 私仓验证 > 挂载结果.txt && echo ' + proof + ' > ' + proof + '.txt';
      call = [['use_pack', {pack: 'sandbox'}], ['sandbox_exec', {command, timeoutMs: 30000}]][tools.length];
    }
    if (heart && stage().split('/')[0]==='heart-tools') call=['workspace_write',{path:'不应出现.md',content:'rejected'}];
    const indexText=system.split('\n').filter(line=>line.startsWith('置顶偏好 · ') || line.startsWith('主题目录 · ')).join('\n');
    const row={event:'model',stage:stage(),scenario,indexChars:indexText.length,tools:body.tools?.length??0,systemHash:createHash('sha256').update(system).digest('hex'),
      ownerA:system.includes('青岚口吻'),ownerB:system.includes('晚星口吻'),pinned:system.includes('沿河优先'),index:system.includes('午后路线'),
      detailsInSystem:system.includes('玉兰桥东端'),recalled:goal.includes('玉兰桥东端'),recalledTitle:goal.includes('## 午后路线'),foreign:all.includes('松塔私记'),
      seenSensitive:goal.includes('墨色锦盒'),action:call?.[0],receipts:tools.map(m=>String(m.content).slice(0,250))};
    log(row);
    const answer=heart?'今天要不要到玉兰桥东端走走？':scenario==='child'?'清单已存好，我们在南门集合。':goal.includes('口令提示')?'墨色锦盒':scenario==='recall'?'沿着玉兰桥东端走就好。':'记下了。';
    const delta=call?{tool_calls:[{index:0,id:'call-'+calls,type:'function',function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{content:answer};
    const choice={index:0,finish_reason:call?'tool_calls':'stop'};
    if(body.stream) return res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify({choices:[{...choice,delta}]})+'\n\ndata: [DONE]\n\n');
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{...choice,message:{role:'assistant',...delta}}]}));
  } catch(e) {log({event:'fixture-error',message:String(e)});res.writeHead(500).end();}
}).listen(29375,'127.0.0.1',()=>log({event:'listen',port:29375}));
