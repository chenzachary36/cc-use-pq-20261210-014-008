import { entryDesks,routes,slotOf } from '../trail/catalog.js';
import { choices,isClosed,nextStatus } from '../trail/availability.js';
import { entryReadiness,returnReadiness } from './checkpoint.js';
import { owned } from './operations.js';
import { integer,lookup } from '../trail/guards.js';

function basic(group,at) {
  const phase=nextStatus(group,at);
  const route=routes[group.route];
  const slot=slotOf(group.route,group.slot);
  return {
    id:group.id,route:group.route,title:route.title,slot:group.slot,
    window:{ start:slot.start,last:slot.last,end:slot.end },
    phase,status:labels(phase),people:group.people,reserved:group.reserved,
    admitted:group.admitted,returned:group.returned,cancelled:group.cancelled,
    returnReason:group.returnReason,
  };
}
function labels(phase) {
  return { held:'预约有效',inside:'在途',returned:'已归还',cancelled:'已取消',expired:'预约过期' }[phase];
}
export function home(state) {
  return { sequence:state.sequence,minute:state.minute,routes:choices(state) };
}
export function visitor(state,id,proof) {
  const group=owned(state,id,proof);
  return {
    sequence:state.sequence,minute:state.minute,...basic(group,state.minute),
    closed:isClosed(state,group.route),notice:state.closures[group.route]?.reason ?? null,
    contact:group.contact,
  };
}
// 队列行保持轻量：未选中的预约只带岗位与打开状态，交接明细只在 handoff 视图按需取。
function queueRow(state,group,mode) {
  return {
    ...basic(group,state.minute),contact:group.contact,
    closed:isClosed(state,group.route),readiness:mode === 'entry' ? entryReadiness(state,group):returnReadiness(state,group),
    desk:group.desk,deskTitle:entryDesks[group.desk].title,onDuty:state.desks[group.desk].onDuty,
    opened:group.opened,openedBy:group.openedBy,openedByTitle:group.openedBy ? entryDesks[group.openedBy].title:null,
    ...(mode === 'return' ? { admissionDesk:group.admissionDesk,admissionDeskTitle:entryDesks[group.admissionDesk].title }:{}),
  };
}
export function desk(state,mode,deskId) {
  const sequence=state.sequence;
  const minute=state.minute;
  const desks=Object.values(state.desks).map(row => ({ id:row.id,title:entryDesks[row.id].title,onDuty:row.onDuty,
    note:row.note,minute:row.minute }));
  if (mode === 'return') {
    const groups=Object.values(state.groups).filter(group => group.phase === 'inside')
      .map(group => queueRow(state,group,'return'));
    return { sequence,minute,desks,eligible:groups,routes:choices(state).map(({ id,title,closed }) => ({ id,title,closed })) };
  }
  const current=deskId ?? Object.values(state.desks).find(row => row.onDuty)?.id ?? Object.keys(state.desks)[0];
  lookup(state.desks,current,'核验工作台');
  const held=Object.values(state.groups).filter(group => nextStatus(group,state.minute) === 'held');
  const mine=held.filter(group => group.desk === current).map(group => queueRow(state,group,'entry'));
  const others=held.filter(group => group.desk !== current)
    .map(group => ({ ...queueRow(state,group,'entry'),mine:false }));
  return {
    sequence,minute,desk:current,deskTitle:entryDesks[current].title,onDuty:state.desks[current].onDuty,
    desks,eligible:mine,others,
    routes:choices(state).map(({ id,title,closed }) => ({ id,title,closed })),
  };
}
export function handoffView(state,{ id }) {
  const group=lookup(state.groups,id,'预约');
  return {
    sequence:state.sequence,minute:state.minute,id:group.id,desk:group.desk,deskTitle:entryDesks[group.desk].title,
    chain:group.chain.map(row => ({ ...row,
      deskTitle:row.desk ? entryDesks[row.desk].title:null,
      fromTitle:row.from ? entryDesks[row.from].title:null,
      toTitle:row.to ? entryDesks[row.to].title:null })),
    handoffs:state.events.filter(event => event.action === 'handoff' && event.ids.includes(id))
      .map(event => ({ sequence:event.sequence,minute:event.minute,from:event.from,to:event.to,
        fromTitle:entryDesks[event.from].title,toTitle:entryDesks[event.to].title,note:event.note })),
  };
}
export function record(state,id) {
  const group=lookup(state.groups,id,'预约');
  return {
    sequence:state.sequence,minute:state.minute,...basic(group,state.minute),
    contact:group.contact,youngest:group.youngest,admissionNote:group.admissionNote,returnNote:group.returnNote,
    desk:group.desk,deskTitle:entryDesks[group.desk].title,
    admissionDesk:group.admissionDesk,
    admissionDeskTitle:group.admissionDesk ? entryDesks[group.admissionDesk].title:null,
    chain:group.chain.map(row => ({ ...row,
      deskTitle:row.desk ? entryDesks[row.desk].title:null,
      fromTitle:row.from ? entryDesks[row.from].title:null,
      toTitle:row.to ? entryDesks[row.to].title:null })),
  };
}
const actionLabels={ reserve:'预约',cancel:'取消',admit:'入场',return:'归还',alert:'开放调整',
  tick:'现场时钟',open:'打开待办',handoff:'工作台交接',duty:'当班调整' };
export function evidence(state,{ id,after=0,size=12 }) {
  integer(after,0,state.sequence,'起点');
  integer(size,1,40,'页长');
  if (id) lookup(state.groups,id,'预约');
  const rows=state.events.filter(event => event.sequence > after && (!id || event.id === id
    || (event.action === 'handoff' && event.ids.includes(id))));
  const selected=rows.slice(0,size);
  return {
    sequence:state.sequence,
    rows:selected.map(event => ({ ...event,actionLabel:actionLabels[event.action] ?? event.action,
      deskTitle:event.desk ? entryDesks[event.desk].title:null,
      fromTitle:event.from ? entryDesks[event.from].title:null,
      toTitle:event.to ? entryDesks[event.to].title:null })),
    next:rows.length > size ? selected.at(-1).sequence : null,
  };
}
