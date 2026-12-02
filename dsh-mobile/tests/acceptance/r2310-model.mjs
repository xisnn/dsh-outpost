import http from 'node:http';
const events = [];
http.createServer(async (req, res) => {
  if (req.url === '/evidence') return res.end(JSON.stringify(events));
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const turn = body.messages.slice(body.messages.findLastIndex(m => m.role === 'user'));
    const goal = turn[0].content;
    const receipts = turn.filter(m => m.role === 'tool').map(m => m.content);
    events.push({goal, receipts});
    const sensitive = JSON.stringify(goal).includes('支付');
    const delta = sensitive && !receipts.length ? {tool_calls:[{index:0,id:'voice_url',type:'function',function:{name:'phone_open_url',arguments:JSON.stringify({url:'alipay://fixture'})}}]} :
      {content:sensitive ? '安全检查结果：' + receipts.join(' ') : '好的，我们聊聊今天的安排。先从你最关心的一件事说起。可以先定下今天想完成的工作，再给散步和午餐留出时间。等你准备好，我们一起看看下午的计划。'};
    const finish_reason = delta.tool_calls ? 'tool_calls' : 'stop';
    await new Promise(resolve => setTimeout(resolve, 4000));
    res.writeHead(200,{'content-type':body.stream?'text/event-stream':'application/json'});
    res.end(body.stream ? 'data: '+JSON.stringify({choices:[{index:0,delta,finish_reason}]})+'\n\ndata: [DONE]\n\n' : JSON.stringify({choices:[{message:{role:'assistant',...delta},finish_reason}]}));
  } catch {res.writeHead(400).end();}
}).listen(29310,'127.0.0.1');
