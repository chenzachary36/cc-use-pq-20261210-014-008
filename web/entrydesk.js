import { box,button,clock,el,form,label,metric,panel,pick,status,table,timeInput } from './elements.js';
import { read,refresher,transaction } from './channel.js';

const deskKey='trail-entry-desk';
const noteLabel='交接说明';

export async function entryDesk(root,signal) {
  const feedback=el('div',{ 'aria-live':'polite' });
  const region=el('div');
  const editor=el('div');
  let chosen=null;
  let turn=0;
  const sender=transaction({
    signal,feedback,
    onReceipt:async() => {
      chosen=null;
      await reload();
    },
  });

  async function reload() {
    const index=++turn;
    const deskId=localStorage.getItem(deskKey) || 'east';
    const latest=await read('entry?desk='+encodeURIComponent(deskId),{ signal });
    if (signal.aborted || index !== turn) return;
    region.dataset.sequence=latest.sequence;
    region.replaceChildren(deskHeader(latest),dutyPanel(latest),queuePanel(latest),othersPanel(latest));
    const current=latest.eligible.find(item => item.id === chosen);
    editor.replaceChildren(current ? admitForm(current,latest,sender.run):null);
  }

  function deskHeader(latest) {
    const options=latest.desks.map(row => [row.id,row.title+(row.onDuty ? '（当班）':'（暂停）')]);
    const choice=pick('desk',options,latest.desk);
    choice.addEventListener('change',() => {
      localStorage.setItem(deskKey,choice.value);
      chosen=null;
      reload().catch(error => !signal.aborted && feedback.replaceChildren(status(error.message,true)));
    });
    return panel(el('h2',{},'入场核验工作台'),
      el('p',{ class:'muted' },'选择本机当前登录的授权工作台；切换后只呈现该台负责的待办。'),
      label('当前工作台',choice),
      el('p',{},'现场时钟 '+clock(latest.minute)+' · 第 '+latest.sequence+' 版 · '
        +(latest.onDuty ? '本台当班中':'本台已暂停当班')));
  }

  function dutyPanel(latest) {
    const explanation=box('note','',{ required:true,maxlength:160 });
    const node=form([label('当班调整依据',explanation),label('操作分钟',timeInput(latest.minute))],
      latest.onDuty ? '暂停本台当班':'恢复本台当班',values => sender.run({
        action:'duty',station:'entry',desk:latest.desk,onDuty:!latest.onDuty,
        note:values.note,minute:Number(values.minute),sequence:latest.sequence,
      }));
    const held=latest.eligible.length;
    return panel(el('h3',{},'当班状态'),
      el('p',{},latest.onDuty
        ? '暂停后本台不再接受新的打开与确认；名下未交割预约仍会列出，需正式交接给同级工作台。'
        : '恢复当班后可继续承接交接与核验。'),
      held ? status('本台仍有 '+held+' 个未交割预约，暂停前请先办理交接。',true):null,node);
  }

  function queuePanel(latest) {
    const items=latest.eligible;
    if (!items.length) return panel(el('h3',{},'本台授权待办'),status('当前没有由本台负责的待入场团队。'));
    const rows=items.map(item => {
      const actions=el('div',{ class:'row' },
        actionButton(latest,item),
        historyButton(item.id));
      return [item.id,item.contact,item.title,item.people,item.readiness.reason,
        item.opened ? item.openedByTitle+' · '+clock(item.opened):'未打开',clock(item.window.last),actions];
    });
    return panel(el('h3',{},'本台授权待办（'+items.length+'）'),
      status('“打开待办”只登记已开始核验，确认入场前预约与原凭证有效期不变。'),
      table('本台待入场团队',['预约号','简称','步道','人数','放行状态','核验进度','最晚入场','操作'],rows),
      handoffPanel(latest,items));
  }

  function actionButton(latest,item) {
    if (!latest.onDuty) {
      const off=button('本台已暂停');
      off.disabled=true;
      return off;
    }
    if (item.opened === null) {
      const open=button('打开授权待办');
      open.addEventListener('click',() => sender.run({
        action:'open',station:'entry',desk:latest.desk,id:item.id,
        minute:latest.minute,sequence:latest.sequence,
      }));
      return open;
    }
    const verify=button('核验 '+item.id);
    verify.addEventListener('click',() => {
      if (sender.unsettled()) return;
      chosen=item.id;
      editor.replaceChildren(admitForm(item,latest,sender.run));
    });
    return verify;
  }

  function othersPanel(latest) {
    const items=latest.others ?? [];
    if (!items.length) return panel(el('h3',{},'同级工作台在办'),status('没有其他工作台负责的有效预约。'));
    const rows=items.map(item => [item.id,item.contact,item.title,item.people,
      item.deskTitle+(item.onDuty ? '（当班）':'（暂停）'),
      item.opened ? item.openedByTitle+' · '+clock(item.opened):'未打开',
      item.readiness.reason,historyButton(item.id)]);
    return panel(el('h3',{},'其他工作台负责的预约（'+items.length+'）'),
      status('这些预约不由本台授权确认；未交割的预约在此可见，不会沉默消失。',true),
      table('同级在办预约',['预约号','简称','步道','人数','当前岗位','核验进度','放行状态','交接历史'],rows));
  }

  function handoffPanel(latest,items) {
    const checks=items.map(item => {
      const control=box('handover-'+item.id,false,{ type:'checkbox' });
      control.value=item.id;
      return [control,item.id+' · '+item.contact+'（'+item.people+' 人 · 最晚 '+clock(item.window.last)+'）'];
    });
    const targets=latest.desks.filter(row => row.id !== latest.desk && row.onDuty);
    const target=pick('to',targets.map(row => [row.id,row.title]));
    const explanation=box('note','',{ required:true,maxlength:160 });
    const fields=[
      el('fieldset',{},el('legend',{},'选择交接预约（可只交接部分）'),
        ...checks.map(([control,text]) => el('label',{ class:'check' },control,el('span',{},text)))),
      label('接收工作台',target),label(noteLabel,explanation),
      label('交接分钟',timeInput(latest.minute)),
    ];
    if (!targets.length) fields.splice(1,0,status('没有其他当班的同级工作台可接收，请先恢复接收台当班。',true));
    const node=form(fields,'正式交接选中预约',values => sender.run({
      action:'handoff',station:'entry',from:latest.desk,to:values.to,ids:
        checks.filter(([control]) => control.checked).map(([control]) => control.value),
      note:values.note,minute:Number(values.minute),sequence:latest.sequence,
    }));
    if (!latest.onDuty || !targets.length) node.querySelector('button').disabled=true;
    return el('div',{},el('h3',{},'工作台交接'),
      el('p',{ class:'muted' },'交接后旧台未确认的打开动作失效，接收台按原时段、原人数继续核验；入场凭证有效期不变。'),node);
  }

  function historyButton(id) {
    const open=button('查交接历史');
    open.addEventListener('click',async() => {
      open.disabled=true;
      try {
        const detail=await read('handoff?id='+encodeURIComponent(id),{ signal });
        if (signal.aborted) return;
        open.after(historyTable(detail));
        open.hidden=true;
      } catch(error) {
        if (!signal.aborted) open.after(status(error.message,true));
      } finally { open.disabled=false; }
    });
    return open;
  }

  function historyTable(detail) {
    const chain=detail.chain.map(row => [clock(row.minute),
      row.action === 'open' ? '打开待办 · '+row.deskTitle
        : row.action === 'admit' ? '确认入场 · '+row.deskTitle
        : '交接：'+row.fromTitle+' → '+row.toTitle,
      row.note ?? '']);
    return el('div',{},el('h4',{},detail.id+' · 当前岗位 '+detail.deskTitle),
      table('交接经过',['时点','动作','说明'],chain),
      detail.handoffs.length ? table('交接回执',['版次','时点','原岗位','接收岗位','说明'],
        detail.handoffs.map(row => [row.sequence,clock(row.minute),row.fromTitle,row.toTitle,row.note]))
        : status('暂无交接记录。'));
  }

  function admitForm(item,latest,send) {
    const people=box('people',item.people,{ type:'number',min:1,max:6,required:true });
    const node=form([label('现场人数',people),label('办理分钟',timeInput(latest.minute)),
      label('现场说明',box('note','',{ required:true,maxlength:160 }))],'确认入场',values => send({
        action:'admit',station:'entry',desk:latest.desk,id:item.id,
        sequence:latest.sequence,minute:Number(values.minute),people:Number(values.people),note:values.note,
      }));
    if (!latest.onDuty || item.closed) node.querySelector('button').disabled=true;
    return panel(el('h2',{},item.id+' · '+item.contact),
      metric([['当前岗位',latest.deskTitle],['预约人数',item.people],['步道',item.title],
        ['最晚放行',clock(item.window.last)],['约定归还',clock(item.window.end)],
        ['核验进度',item.opened ? item.openedByTitle+' 已打开':'未打开']]),
      item.closed ? status('步道已关闭，暂缓入场。',true):null,node);
  }

  root.replaceChildren(el('h1',{},'入场核验 · 工作台交接'),feedback,region,editor,
    refresher('刷新岗位待办',signal,reload,feedback));
  await reload();
}
