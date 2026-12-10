import { button,clock,el,label,pick,status,table } from './elements.js';
import { params,read } from './channel.js';

const stations={ visitor:'访客',entry:'入场岗',return:'归还岗',control:'运营岗' };
function describe(row) {
  if (row.actionLabel) return row.actionLabel;
  return { reserve:'预约',cancel:'取消',admit:'入场',return:'归还',alert:'开放调整',
    tick:'现场时钟',open:'打开待办',handoff:'工作台交接',duty:'当班调整' }[row.action] ?? row.action;
}
function place(row) {
  if (row.action === 'handoff') return (row.fromTitle ?? row.from)+' → '+(row.toTitle ?? row.to);
  if (row.deskTitle) return stations[row.station]+' · '+row.deskTitle;
  return stations[row.station] ?? row.station;
}
export async function browse(root,version,signal,id) {
  const area=el('div');
  const feedback=el('div',{ 'aria-live':'polite' });
  const more=button('下一页原据');
  const pageSize=pick('size',[['6','每页六条'],['12','每页十二条'],['30','每页三十条']]);
  const information=el('p',{},'第 '+version+' 版');
  let next=0;
  let rows=[];
  let serial=0;
  async function load(reset) {
    const ticket=++serial;
    more.disabled=true;
    const after=reset ? 0:next;
    try {
      const query={ version,after,size:Number(pageSize.value) };
      if (id) query.id=id;
      const result=await read('evidence?'+params(query),{ signal });
      if (signal.aborted || ticket !== serial) return;
      rows=reset ? result.rows:rows.concat(result.rows);
      next=result.next;
      more.hidden=next === null;
      information.textContent='第 '+result.sequence+' 版 · '+rows.length+' 条原据';
      feedback.replaceChildren();
      area.replaceChildren(rows.length ? table('现场原据',['版次','预约号','时点','动作','岗位/工作台','人数','说明'],
        rows.map(row => [row.sequence,row.id ?? (row.ids ? row.ids.join('、'):'—'),
          clock(row.minute),describe(row),place(row),row.people,row.note])):status('没有现场原据。'));
    } catch(error) {
      if (!signal.aborted && ticket === serial) feedback.replaceChildren(status(error.message,true));
    } finally { if (ticket === serial) more.disabled=false; }
  }
  more.addEventListener('click',() => next !== null && load(false));
  pageSize.addEventListener('change',() => load(true));
  root.replaceChildren(el('h2',{},'现场原据分页'),information,label('页长',pageSize),feedback,area,more);
  await load(true);
}
