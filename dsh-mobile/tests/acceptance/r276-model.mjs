import http from 'node:http';
import {appendFileSync, mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {gzipSync} from 'node:zlib';

const directory = process.argv[2];
mkdirSync(join(directory, 'wire'), {recursive: true});
const counts = new Map();
for (const name of readdirSync(join(directory, 'wire'))) {
  const match = /^([a-z]+-[a-z]+)-(\d+)\.request\.gz$/.exec(name);
  if (match) counts.set(match[1], Math.max(counts.get(match[1]) ?? 0, Number(match[2])));
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = row => appendFileSync(join(directory, 'wire.jsonl'), JSON.stringify(row) + '\n');
http.createServer(async (req, res) => {
  try {
    const label = req.url.split('/')[1];
    if (req.method !== 'POST' || !['chat','responses','claude','deepseek','gemini'].includes(label)) return res.writeHead(404).end();
    const parts = [];
    for await (const part of req) parts.push(part);
    const raw = Buffer.concat(parts);
    const body = JSON.parse(raw);
    const group = ['journey', 'corpus', 'quotes'].find(scenario => req.url.includes('/' + scenario + '/')) ?? 'runtime';
    const name = label + '-' + group;
    const n = (counts.get(name) ?? 0) + 1;
    counts.set(name, n);
    const stem = name + '-' + String(n).padStart(2, '0');
    writeFileSync(join(directory, 'wire', stem + '.request.gz'), gzipSync(raw));
    const note = group === 'corpus' && n <= 14 ? n : (group === 'journey' || group === 'quotes') && n >= 2 && n <= 33 ? n - 1 : 0;
    const call = note ? {name:'workspace_read', args:{path:'note' + note + '.txt'}} : null;
    const read = n === 1 ? 0 : 896, input = 1024, output = 32;
    const id = 'read-' + n;
    const walking = /第 \d+ 段的步道怎么走？/.test(JSON.stringify(body.messages?.at(-1) ?? ''));
    const answer = walking ? '从木桥向东走，到第二个路口左转。河岸沿途有三个休息点。'.repeat(5) : '已按笔记核对清晨步行路线。';
    let data;
    if (label === 'claude') {
      const usage = {input_tokens: input-read-64, output_tokens:output, cache_read_input_tokens: read, cache_creation_input_tokens:64};
      const content = call ? [{type:'tool_use',id,name:call.name,input:call.args}] : [{type:'text',text:answer}];
      data = {type:'message',role:'assistant',stop_reason:call?'tool_use':'end_turn',content,usage};
    } else if (label === 'responses') {
      data = {status:'completed',output:call ? [{type:'function_call',call_id:id,name:call.name,arguments:JSON.stringify(call.args)}] : [{type:'message',role:'assistant',content:[{type:'output_text',text:answer}]}],usage:{input_tokens:input,output_tokens:output,input_tokens_details:{cached_tokens:read}}};
    } else if (label === 'gemini') {
      data = {candidates:[{content:{role:'model',parts:call?[{functionCall:call}]:[{text:answer}]},finishReason:'STOP'}],usageMetadata:{promptTokenCount:input,candidatesTokenCount:output,cachedContentTokenCount:read}};
    } else {
      const usage = {prompt_tokens:input,completion_tokens:output,...(label==='deepseek' ? {prompt_cache_hit_tokens:read,prompt_cache_miss_tokens:input-read} : {prompt_tokens_details:{cached_tokens:read}})};
      const message = call ? {role:'assistant',tool_calls:[{id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]} : {role:'assistant',content:answer};
      data = {choices:[{index:0,message,finish_reason:call?'tool_calls':'stop'}],usage};
      if (JSON.stringify(body.messages?.at(-1) ?? '').includes('R276-STREAM')) {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        const frames=[];
        for(let i=1;i<=90;i++) { const packet='data: '+JSON.stringify({choices:[{index:0,delta:{content:'第'+i+'段沿着河岸向前。'},finish_reason:null}]})+'\n\n';frames.push(packet);res.write(packet);await sleep(42); }
        frames.push('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: '+JSON.stringify({choices:[],usage})+'\n\ndata: [DONE]\n\n');
        res.end(frames.at(-1));writeFileSync(join(directory,'wire',stem+'.response.gz'),gzipSync(frames.join('')));log({stem,at:Date.now(),group,label,n,streamChunks:90});return;
      }
    }
    let response=JSON.stringify(data);
    if (label==='claude') {
      const events=[{type:'message_start',message:{role:'assistant',usage:data.usage}}];
      if (call) events.push({type:'content_block_start',index:0,content_block:data.content[0]});
      else events.push({type:'content_block_delta',index:0,delta:{type:'text_delta',text:answer}});
      events.push({type:'message_delta',delta:{stop_reason:data.stop_reason},usage:{output_tokens:output}}, {type:'message_stop'});
      response=events.map(event=>'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join('');
    }
    writeFileSync(join(directory,'wire',stem+'.response.gz'),gzipSync(response));
    log({stem,at:Date.now(),group,label,n});res.writeHead(200,{'Content-Type':label==='claude'?'text/event-stream':'application/json'}).end(response);
  } catch(error){log({error:String(error)});res.writeHead(500).end();}
}).listen(29376,'127.0.0.1');
