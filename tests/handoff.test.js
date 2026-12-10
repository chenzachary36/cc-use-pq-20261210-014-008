import assert from 'node:assert/strict';
import test from 'node:test';
import { empty,transition } from '../station/operations.js';
import { desk,evidence,handoffView,record } from '../station/views.js';
import { scenario } from './fixture.js';

function handoff(session,ids,extra={}) {
  const state=session.state();
  return session.step('handoff',{ station:'entry',from:'east',to:'west',ids,
    note:'东台临时关闭，正式交接',minute:state.minute,...extra });
}

test('新预约默认归属当班主台，入场台视图区分本台与同级在办',() => {
  const session=scenario();
  const a=session.reserve('ridge','early',3);
  const b=session.reserve('fern','early',2);
  assert.equal(session.state().groups[a].desk,'east');
  const east=desk(session.state(),'entry','east');
  assert.deepEqual(east.eligible.map(row => row.id),[a,b]);
  assert.equal(east.eligible[0].deskTitle,'东入场台');
  assert.equal(east.others.length,0);
  const west=desk(session.state(),'entry','west');
  assert.equal(west.eligible.length,0);
  assert.deepEqual(west.others.map(row => row.id),[a,b]);
  assert.equal(west.others[0].onDuty,true);
});

test('部分交接后未交割预约仍归原台，队列不会沉默消失',() => {
  const session=scenario();
  const a=session.reserve('ridge','early',3);
  const b=session.reserve('ridge','early',2);
  const c=session.reserve('fern','early',2);
  handoff(session,[a,c]);
  const state=session.state();
  assert.equal(state.groups[a].desk,'west');
  assert.equal(state.groups[c].desk,'west');
  assert.equal(state.groups[b].desk,'east');
  const east=desk(state,'entry','east');
  assert.deepEqual(east.eligible.map(row => row.id),[b]);
  const west=desk(state,'entry','west');
  assert.deepEqual(west.eligible.map(row => row.id),[a,c]);
  assert.deepEqual(west.others.map(row => row.id),[b]);
  const event=state.events.at(-1);
  assert.deepEqual(event.ids,[a,c]);
  assert.equal(event.from,'east');
  assert.equal(event.to,'west');
  assert.equal(event.people,2);
});

test('原台已打开未确认的动作在交接后失效，新台重新打开并确认入场',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',4);
  session.step('open',{ station:'entry',desk:'east',id,minute:510,sequence:session.state().sequence });
  let group=session.state().groups[id];
  assert.equal(group.opened,510);
  assert.equal(group.openedBy,'east');
  handoff(session,[id],{ minute:512 });
  group=session.state().groups[id];
  assert.equal(group.opened,null);
  assert.equal(group.openedBy,null);
  assert.equal(group.desk,'west');
  assert.deepEqual(group.chain.map(row => row.action),['open','handoff']);
  // 旧台拿着交接前的旧版次继续确认：先因版次失效被拒，刷新后仍无权。
  session.reject('admit',{ station:'entry',desk:'east',id,people:4,note:'旧台补确认',minute:513,
    sequence:session.state().sequence },'desk',403);
  session.reject('open',{ station:'entry',desk:'east',id,minute:513,
    sequence:session.state().sequence },'desk',403);
  session.step('open',{ station:'entry',desk:'west',id,minute:513,sequence:session.state().sequence });
  session.admit(id,514);
  group=session.state().groups[id];
  assert.equal(group.phase,'inside');
  assert.equal(group.admissionDesk,'west');
  assert.equal(group.admitted,514);
  // 原凭证的时段和人数不变。
  assert.equal(group.people,4);
  assert.equal(group.slot,'early');
});

test('已确认入场的事实受保护，交接不能带走在途或过期预约',() => {
  const session=scenario();
  const done=session.reserve('ridge','early',3);
  const later=session.reserve('ridge','early',2);
  session.admit(done,510);
  session.tick(571);
  assert.equal(session.state().groups[later].phase,'held');
  session.reject('handoff',{ station:'entry',from:'east',to:'west',ids:[done],
    note:'尝试交接在途',minute:571,sequence:session.state().sequence },'phase',409);
  session.reject('handoff',{ station:'entry',from:'east',to:'west',ids:[later],
    note:'尝试交接过期',minute:571,sequence:session.state().sequence },'phase',409);
  assert.equal(session.state().groups[done].admissionDesk,'east');
  assert.equal(session.state().groups[later].desk,'east');
});

test('暂停当班的工作台不能再打开或确认，恢复或交接后才可继续',() => {
  const session=scenario();
  const id=session.reserve('fern','early',2);
  session.step('duty',{ station:'entry',desk:'east',onDuty:false,note:'东台设备检修',
    minute:485,sequence:session.state().sequence });
  assert.equal(session.state().desks.east.onDuty,false);
  session.reject('open',{ station:'entry',desk:'east',id,minute:486,
    sequence:session.state().sequence },'duty',403);
  session.reject('admit',{ station:'entry',desk:'east',id,people:2,note:'暂停台确认',minute:486,
    sequence:session.state().sequence },'duty',403);
  // 暂停台名下预约在视图中仍可见，提示必须交接。
  const east=desk(session.state(),'entry','east');
  assert.equal(east.onDuty,false);
  assert.deepEqual(east.eligible.map(row => row.id),[id]);
  handoff(session,[id],{ minute:487 });
  session.admit(id,488);
  assert.equal(session.state().groups[id].admissionDesk,'west');
  session.step('duty',{ station:'entry',desk:'east',onDuty:true,note:'检修完成',
    minute:489,sequence:session.state().sequence });
  assert.equal(session.state().desks.east.onDuty,true);
});

test('交接校验：同级台、有效勾选、本台负责、接收台当班缺一不可',() => {
  const session=scenario();
  const id=session.reserve('grove','early',2);
  const base={ station:'entry',from:'east',to:'west',ids:[id],note:'正式交接',
    minute:480,sequence:session.state().sequence };
  session.reject('handoff',{ ...base,to:'north' },'missing',404);
  session.reject('handoff',{ ...base,to:'east' },'desk',409);
  session.reject('handoff',{ ...base,ids:[] },'ids',409);
  session.reject('handoff',{ ...base,from:'west' },'desk',409);
  session.reject('handoff',{ ...base,note:'   ' },'text');
  session.step('duty',{ station:'entry',desk:'west',onDuty:false,note:'西台也关',
    minute:481,sequence:session.state().sequence });
  session.reject('handoff',{ ...base,minute:482,sequence:session.state().sequence },'duty',403);
  assert.equal(session.state().groups[id].desk,'east');
});

test('打开待办只登记本台负责的预约，别台无权打开但可查看进度',() => {
  const session=scenario();
  const id=session.reserve('fern','early',2);
  session.step('open',{ station:'entry',desk:'east',id,minute:482,sequence:session.state().sequence });
  // 西台不是负责岗位，交接前不能打开同一原号。
  session.reject('open',{ station:'entry',desk:'west',id,minute:483,
    sequence:session.state().sequence },'desk',403);
  // 重复打开也被拒。
  session.reject('open',{ station:'entry',desk:'east',id,minute:484,
    sequence:session.state().sequence },'open',409);
  const row=desk(session.state(),'entry','west').others.find(item => item.id === id);
  assert.equal(row.openedByTitle,'东入场台');
  assert.equal(row.opened,482);
  assert.equal(record(session.state(),id).chain[0].deskTitle,'东入场台');
  // 交接后西台成为负责岗位，即可打开同一原号。
  handoff(session,[id],{ minute:485 });
  assert.doesNotThrow(() => session.step('open',
    { station:'entry',desk:'west',id,minute:486,sequence:session.state().sequence }));
  assert.equal(session.state().groups[id].openedBy,'west');
});

test('交接历史与原据视图记录实际岗位，冻结版次可回看交接经过',() => {
  const session=scenario();
  const id=session.reserve('ridge','early',4);
  session.step('open',{ station:'entry',desk:'east',id,minute:510,sequence:session.state().sequence });
  const frozen=session.state();
  handoff(session,[id],{ minute:512 });
  session.step('open',{ station:'entry',desk:'west',id,minute:513,sequence:session.state().sequence });
  session.admit(id,514);
  const history=handoffView(session.state(),{ id });
  assert.equal(history.deskTitle,'西入场台');
  assert.equal(history.handoffs.length,1);
  assert.equal(history.handoffs[0].fromTitle,'东入场台');
  assert.equal(history.handoffs[0].toTitle,'西入场台');
  assert.deepEqual(history.chain.map(row => row.action),['open','handoff','open','admit']);
  const page=record(session.state(),id);
  assert.equal(page.admissionDeskTitle,'西入场台');
  assert.equal(page.chain[1].fromTitle,'东入场台');
  // 交接前的冻结版次：预约仍归东台，没有交接记录。
  const oldHistory=handoffView(frozen,{ id });
  assert.equal(oldHistory.deskTitle,'东入场台');
  assert.equal(oldHistory.handoffs.length,0);
  assert.deepEqual(oldHistory.chain.map(row => row.action),['open']);
  const journal=evidence(session.state(),{ id,size:20 });
  const handoffEvent=journal.rows.find(row => row.action === 'handoff');
  assert.equal(handoffEvent.actionLabel,'工作台交接');
  assert.deepEqual(handoffEvent.ids,[id]);
  assert.equal(handoffEvent.fromTitle,'东入场台');
  assert.equal(handoffEvent.toTitle,'西入场台');
  assert.equal(journal.rows.filter(row => row.action === 'admit')[0].deskTitle,'西入场台');
  assert.equal(empty().desks.east.onDuty,true);
  assert.equal(empty().desks.west.onDuty,true);
  assert.throws(() => evidence(session.state(),{ id:'T9999' }),{ code:'missing' });
});
