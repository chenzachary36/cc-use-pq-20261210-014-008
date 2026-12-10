import { button,clock,el,link,metric,panel,status,table } from './elements.js';
import { params,read } from './channel.js';

function chainTable(chain) {
  if (!chain.length) return status('暂无岗位交接经过。');
  return table('岗位与交接经过',['时点','动作','岗位','说明'],chain.map(row => [
    clock(row.minute),
    row.action === 'open' ? '打开待办':row.action === 'admit' ? '确认入场':'工作台交接',
    row.action === 'handoff' ? (row.fromTitle ?? row.from)+' → '+(row.toTitle ?? row.to)
      : (row.deskTitle ?? row.desk),
    row.note ?? '—',
  ]));
}
export async function showCase(root,signal) {
  const query=new URLSearchParams(location.search);
  const id=query.get('id');
  const version=query.get('version');
  const fields={ id };
  if (version !== null) fields.version=version;
  const data=await read('record?'+params(fields),{ signal });
  if (signal.aborted) return;
  const evidence=el('div');
  const open=button('展开此号现场原据');
  open.addEventListener('click',async() => {
    open.disabled=true;
    try {
      const { browse }=await import('./journal.js');
      await browse(evidence,data.sequence,signal,id);
      open.hidden=true;
    } catch(error) {
      if (!signal.aborted) evidence.replaceChildren(status(error.message,true));
    } finally { open.disabled=false; }
  });
  root.replaceChildren(el('h1',{},data.id+' · '+data.status),panel(el('p',{},data.title+' · '+data.contact),
    metric([['预约人数',data.people],['预约时点',clock(data.reserved)],['实际入场',clock(data.admitted)],
      ['实际归还',clock(data.returned)],['当前负责岗位',data.deskTitle],
      ['实际入场岗位',data.admissionDeskTitle ?? '—'],['记录版次',data.sequence]]),
    data.admissionNote && el('p',{},'入场说明：'+data.admissionNote),
    data.returnNote && el('p',{},'归还说明：'+data.returnNote)),
    panel(el('h2',{},'交接经过'),chainTable(data.chain)),
    panel(open,evidence),link('返回运营核对','/control'));
}
