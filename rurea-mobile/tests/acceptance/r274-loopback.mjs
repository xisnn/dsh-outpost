import http from 'node:http';
import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const archive = process.argv[2];
const log = event => appendFileSync(join(archive, 'protocol.jsonl'), JSON.stringify(event) + '\n');
const call = (name, args) => ({name, args});
const pack = name => call(name, {pack: 'office'});
const word = call('doc_create_word', {path: '春游.docx', title: '春游手册', blocks: [{type: 'paragraph', text: '周六 · 岸边集合，一起出发。'}, {type: 'page_break'}, {type: 'heading', text: '返程安排'}, {type: 'paragraph', text: '沿步道返回车站。'}]});
const slides = call('doc_create_ppt', {path: '春游.pptx', slides: [{layout: 'cover', title: '春游路线', subtitle: '周六集合'}, {layout: 'bullets', title: '沿途安排', items: ['在车站碰面', '沿岸边步行']}]});
const sheet = call('doc_create_excel', {path: '春游.xlsx', sheets: [{name: '路线', headers: ['日期', '集合点'], rows: [['周六', '车站']]}, {name: '预算', headers: ['项目', '金额'], rows: [['车票', 25]]}]});
const changes = [['word','docx'],['ppt','pptx'],['excel','xlsx']].map(([type, ext]) => call('doc_edit_' + type, {sourcePath:'春游.' + ext, outputPath:'调整.' + ext, operations:[{type:'replace_text', find:'周六', replacement:'周日'}]}));
const scenarios = {word: [pack('use_pack'), word], slides: [slides], sheet: [sheet], edit: changes,
  negative: [call('doc_create_excel',{path:'空白.xlsx', sheets:[{name:'空表',rows:[]}]}),call('doc_preview',{path:'坏包.pptx'}),call('doc_edit_ppt',{sourcePath:'坏包.pptx',outputPath:'不应生成.pptx',operations:[{type:'set_notes',slideNumber:1,notes:'检查'}]})],
  drop:[pack('drop_pack')], off:[pack('use_pack'),call('doc_create_word',{...word.args,path:'关闭.docx'})]};
const schemaHashes = new Set();
const steps = new Map();
const imageFiles = new Set(['春游.docx','春游.pptx','春游.xlsx','调整.docx','调整.pptx','调整.xlsx']);
http.createServer(async (req,res) => {
  try {
    if (req.method !== 'POST') return res.writeHead(405).end();
    const parts = []; for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts));
    if (req.url === '/receipt') {
      if (body.event === 'page') {
        const {path, page, image} = body.data;
        if (!imageFiles.has(path) || ![1,2].includes(page)) return res.writeHead(400).end();
        mkdirSync(join(archive,'previews'),{recursive:true});
        writeFileSync(join(archive,'previews',path + '-' + page + '.jpg'),Buffer.from(image.split(',')[1],'base64'));
        delete body.data.image;
      }
      log(body); return res.end('ok');
    }
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    const messages = body.messages;
    const isSummary = (messages[0]?.content || '').includes('对话上下文压缩器');
    const lastGoal = messages.findLast(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('CASE-'));
    const scenario = isSummary ? 'summary' : lastGoal?.content.match(/CASE-([a-z]+)/)?.[1] || 'chat';
    const schema = JSON.stringify(body.tools || []);
    const hash = createHash('sha256').update(schema).digest('hex');
    if (scenario === 'always' || scenario === 'catalog') {
      const dir = join(archive, 'schemas');
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, scenario + '.json'), schema);
    }
    const names = (body.tools || []).map(t => t.function.name);
    const n = steps.get(scenario) || 0;
    const recent = messages.slice(messages.lastIndexOf(lastGoal) + 1);
    const received = recent.filter(m => m.role === 'tool').map(m => ({id:m.tool_call_id,result:String(m.content).slice(0,670)}));
    const images = recent.flatMap(m => Array.isArray(m.content) ? m.content.filter(part => part.type === 'image_url') : []);
    const cn = schema.split('').filter(c => c.charCodeAt(0) >= 0x2e80).length;
    const event = {event:'model',scenario,step:n,schema:hash,count:names.length,chars:schema.length,estimatedTokens:Math.ceil(cn*.72 + (schema.length-cn)*.28),received,images:images.length};
    if (!schemaHashes.has(hash)) {event.names = names; schemaHashes.add(hash);}
    if (scenario === 'note') event.preservesQuote = messages.some(m => typeof m.content === 'string' && m.content.includes('【用户原话】') && m.content.includes('必须保留岚桥沿岸的步行路线。'));
    const next = scenarios[scenario]?.[n]; steps.set(scenario,n+1);
    if (next) event.requested = next.name;
    log(event);
    const delta = next ? {tool_calls:[{index:0,id:scenario + n,type:'function',function:{name:next.name,arguments:JSON.stringify(next.args)}}]} : {content:isSummary ? '已整理行程和下一步工作。' : '已完成本轮核对。'};
    const finish_reason = next ? 'tool_calls' : 'stop';
    if (body.stream) return res.writeHead(200,{'Content-Type':'text/event-stream'}).end('data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\ndata: [DONE]\n\n');
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{role:'assistant',...delta},finish_reason}]}));
  } catch (e) { log({event:'stubError',reason:String(e)});res.writeHead(500).end(); }
}).listen(29374,'127.0.0.1',() => log({event:'listen',port:29374}));
