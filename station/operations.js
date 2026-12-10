import { createHash } from 'node:crypto';
import { entryDesks,routes } from '../trail/catalog.js';
import { checkEntry,checkReserve,nextStatus } from '../trail/availability.js';
import { integer,lookup,token,verify,words } from '../trail/guards.js';

export const digest=value => createHash('sha256').update(value).digest('hex');
export function empty() {
  return {
    groups:{},closures:{},sequence:0,minute:420,next:1,events:[],
    desks:Object.fromEntries(Object.keys(entryDesks).map(id =>
      [id,{ id,onDuty:true,note:null,minute:null }])),
  };
}
function primaryDesk(state) {
  const active=Object.values(state.desks).filter(desk => desk.onDuty);
  return (active[0] ?? Object.values(state.desks)[0]).id;
}

export function owned(state,id,proof) {
  const group=lookup(state.groups,id,'预约');
  verify(typeof proof === 'string' && digest(proof) === group.proof,'proof','预约凭证不匹配',403);
  return group;
}

function reserve(state,raw) {
  checkReserve(state,raw);
  const id='T'+String(state.next++).padStart(4,'0');
  const group={
    id,proof:digest(token(raw.proof)),route:raw.route,slot:raw.slot,people:raw.people,
    youngest:raw.youngest,contact:words(raw.contact,'团队简称',40),
    phase:'held',reserved:raw.minute,admitted:null,returned:null,cancelled:null,
    admissionNote:null,returnNote:null,returnReason:null,
    desk:primaryDesk(state),opened:null,openedBy:null,admissionDesk:null,chain:[],
  };
  state.groups[id]=group;
  return group;
}
function cancel(state,raw) {
  const group=owned(state,raw.id,raw.proof);
  verify(nextStatus(group,raw.minute) === 'held','phase','预约已不能取消',409);
  group.phase='cancelled';
  group.cancelled=raw.minute;
  return group;
}
function admit(state,raw) {
  const group=lookup(state.groups,raw.id,'预约');
  verify(group.phase === 'held','phase','预约已办理或取消',409);
  verify(raw.station === 'entry','station','请由入场岗位确认',403);
  const desk=lookup(state.desks,raw.desk,'核验工作台');
  verify(desk.onDuty,'duty','该工作台已暂停当班，不能再确认入场',403);
  verify(group.desk === desk.id,'desk','本预约已移交至同级工作台，请刷新待办',403);
  verify(raw.people === group.people,'count','现场人数与预约不一致',409);
  checkEntry(state,group,raw.minute);
  if (group.opened === null) {
    // 旧流程兼容：直接确认视同本台刚打开即办结，仍留下岗位痕迹。
    group.opened=raw.minute;
    group.openedBy=desk.id;
    group.chain.push({ action:'open',desk:desk.id,minute:raw.minute });
  }
  group.phase='inside';
  group.admitted=raw.minute;
  group.admissionDesk=desk.id;
  group.admissionNote=words(raw.note,'现场核验说明');
  group.chain.push({ action:'admit',desk:desk.id,minute:raw.minute });
  return group;
}
function returnGroup(state,raw) {
  const group=lookup(state.groups,raw.id,'预约');
  verify(group.phase === 'inside','phase','尚未入场或已经归还',409);
  verify(raw.station === 'return','station','请由归还岗位确认',403);
  verify(raw.people === group.people,'count','须确认全部人员归还',409);
  verify(['normal','early'].includes(raw.reason),'reason','请选择归还情形');
  group.phase='returned';
  group.returned=raw.minute;
  group.returnReason=raw.reason;
  group.returnNote=words(raw.note,'归还现场说明');
  return group;
}
function alert(state,raw) {
  lookup(routes,raw.route,'步道');
  verify(raw.station === 'control','station','仅运营岗可调整开放状态',403);
  verify(typeof raw.closed === 'boolean','closure','请选择开放状态');
  const previous=state.closures[raw.route]?.closed ?? false;
  verify(previous !== raw.closed,'phase','步道已是这个状态',409);
  state.closures[raw.route]={ closed:raw.closed,minute:raw.minute,reason:words(raw.note,'开放说明') };
  return { route:raw.route,id:null,phase:raw.closed ? 'closed':'open',people:0 };
}
function tick(state,raw) {
  verify(raw.station === 'control','station','仅运营岗可推进演练时钟',403);
  return { route:null,id:null,phase:'clock',people:0 };
}
// 打开授权待办：任一同级在场工作台都可先看同一原号，记录“已开始未确认”。
function openVerification(state,raw) {
  const group=lookup(state.groups,raw.id,'预约');
  verify(group.phase === 'held','phase','预约已办理或取消',409);
  verify(raw.station === 'entry','station','请由入场岗位打开待办',403);
  const desk=lookup(state.desks,raw.desk,'核验工作台');
  verify(desk.onDuty,'duty','该工作台已暂停当班，不能打开待办',403);
  verify(group.desk === desk.id,'desk','本预约已移交至同级工作台，请刷新待办',403);
  verify(nextStatus(group,raw.minute) === 'held','phase','预约已过放行时间',409);
  verify(group.opened === null,'open','此预约已在核验中，请按当前待办办理',409);
  group.opened=raw.minute;
  group.openedBy=desk.id;
  group.chain.push({ action:'open',desk:desk.id,minute:raw.minute });
  return group;
}
// 正式工作台交接：按预约号逐个交割，未列入的预约仍归原台，不允许沉默消失。
function handoff(state,raw) {
  verify(raw.station === 'entry','station','请由入场岗位办理交接',403);
  const from=lookup(state.desks,raw.from,'原工作台');
  const to=lookup(state.desks,raw.to,'接收工作台');
  verify(to.onDuty,'duty','接收工作台未当班，不能承接核验',403);
  verify(from.id !== to.id,'desk','接收台需是另一台同级工作台',409);
  verify(Array.isArray(raw.ids) && raw.ids.length > 0,'ids','请勾选需要交接的预约',409);
  const ids=[...new Set(raw.ids)];
  verify(ids.length === raw.ids.length,'ids','交接预约重复勾选',409);
  for (const id of ids) {
    const group=lookup(state.groups,id,'预约');
    verify(group.desk === from.id,'desk',id+' 当前不由本台负责',409);
    verify(group.phase === 'held' && nextStatus(group,raw.minute) === 'held','phase',
      id+' 已办理、取消或过期，不能交接',409);
  }
  for (const id of ids) {
    const group=state.groups[id];
    group.desk=to.id;
    // 原台未确认的打开动作冻结为历史，不再代表当前授权。
    group.opened=null;
    group.openedBy=null;
    group.chain.push({ action:'handoff',from:from.id,to:to.id,minute:raw.minute,note:raw.note });
  }
  return { id:null,route:null,slot:null,phase:'handoff',people:ids.length };
}
// 工作台暂停/恢复当班；暂停后其名下预约保持可见，必须经交接才能由别台核验。
function deskDuty(state,raw) {
  verify(raw.station === 'entry','station','请由入场岗位调整当班状态',403);
  const desk=lookup(state.desks,raw.desk,'核验工作台');
  verify(typeof raw.onDuty === 'boolean','duty','请选择当班状态');
  verify(desk.onDuty !== raw.onDuty,'phase','工作台已是这个状态',409);
  desk.onDuty=raw.onDuty;
  desk.note=words(raw.note,'当班说明');
  desk.minute=raw.minute;
  return { id:null,route:null,slot:null,phase:raw.onDuty ? 'desk-on':'desk-off',people:0,desk:desk.id };
}
const handlers={ reserve,cancel,admit,return:returnGroup,alert,tick,open:openVerification,handoff,duty:deskDuty };

export function transition(before,raw) {
  verify(raw.sequence === before.sequence,'stale','现场状态已更新，请刷新',409,{ sequence:before.sequence });
  integer(raw.minute,before.minute,1440,'演练分钟');
  const handler=lookup(handlers,raw.action,'办理动作');
  const state=structuredClone(before);
  const item=handler(state,raw);
  state.minute=raw.minute;
  const sequence=++state.sequence;
  const note=raw.action === 'alert' ? state.closures[item.route].reason
    : raw.action === 'admit' ? item.admissionNote
    : raw.action === 'return' ? item.returnNote
    : ['handoff','duty'].includes(raw.action) ? words(raw.note,'办理说明') : null;
  state.events.push({
    sequence,action:raw.action,id:item.id,route:item.route,slot:item.slot ?? null,
    phase:item.phase,people:item.people,minute:raw.minute,station:raw.station ?? 'visitor',
    note,
    desk:raw.action === 'admit' ? raw.desk
      : raw.action === 'open' ? raw.desk
      : raw.action === 'duty' ? raw.desk : null,
    from:raw.action === 'handoff' ? raw.from:null,
    to:raw.action === 'handoff' ? raw.to:null,
    ids:raw.action === 'handoff' ? [...new Set(raw.ids)]:null,
  });
  return { state,receipt:{ sequence,id:item.id,phase:item.phase,minute:raw.minute } };
}
