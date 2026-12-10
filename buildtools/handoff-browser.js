import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { application } from '../station/server.js';
import { instrument } from './profile.js';

const action=(page,name) => page.getByRole('button',{ name,exact:true });
const ready=(page,version) => page.locator('[data-sequence="'+version+'"]').waitFor();

async function operate(origin,body,key) {
  const response=await fetch(origin+'/api/operate',{
    method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':key },
    body:JSON.stringify(body),
  });
  const payload=await response.json();
  assert.equal(response.status,201,payload.message);
  return payload;
}
async function seed(origin) {
  // 三个岭上团体：东台先接手部分，另一个留作未交割，第三个留在同级在办清单。
  const ids=[];
  for (let index=0;index < 3;index++) {
    const receipt=await operate(origin,{
      action:'reserve',route:'ridge',slot:'early',people:2,youngest:20,
      proof:'handoff-proof-'+index,contact:'交接演练'+(index+1)+'号团',
      confirmed:true,minute:420+index,sequence:index,
    },'seed-operation-'+index);
    ids.push(receipt.id);
  }
  return ids;
}
function phaseRows(profile,name) {
  const phase=profile.phases.find(row => row.name === name);
  assert.ok(phase,'缺少分段：'+name);
  return phase;
}
function apiNames(phase) {
  return phase.api.rows.map(row => row.path);
}
async function run(browser,mode) {
  const server=application(resolve('dist',mode));
  await new Promise(done => server.listen(0,'127.0.0.1',done));
  const origin='http://127.0.0.1:'+server.address().port;
  // 两台浏览器均为受控低速网络（80 ms 延迟、240 KB/s、3 倍 CPU 限速）。
  const east=await instrument(browser,false,true);
  const west=await instrument(browser,false,true);
  const calls={ handoff:0,entry:0 };
  for (const client of [east,west]) {
    client.page.on('request',request => {
      const path=new URL(request.url()).pathname;
      if (path === '/api/handoff') calls.handoff++;
      if (path === '/api/entry') calls.entry++;
    });
  }
  try {
    const [first,second,third]=await seed(origin);
    const eastPage=east.page;
    const westPage=west.page;

    await east.step('东台打开授权待办',async page => {
      await page.goto(origin+'/entry');
      await ready(page,3);
      await action(page,'打开授权待办').first().waitFor();
    },true);

    await east.step('东台登记原号已开始核验',async page => {
      await action(page,'打开授权待办').first().click();
      await ready(page,4);
      const cell=page.getByRole('table',{ name:'本台待入场团队' }).getByText(/东入场台 · \d\d:\d\d/);
      await cell.waitFor();
    });

    await east.step('东台选择单团并正式交接',async page => {
      await page.locator('input[name="handover-'+first+'"]').check();
      // 未选中的队列项不允许带出详细交接记录。
      assert.equal(await page.locator('input[name="handover-'+second+'"]').isChecked(),false);
      await page.getByLabel('接收工作台').selectOption('west');
      await page.getByLabel('交接说明').fill('东台临时关闭，单团正式移交西台');
      await page.getByLabel('交接分钟').fill('505');
      await action(page,'正式交接选中预约').click();
      await ready(page,5);
      // 未交割预约仍在东台队列，没有沉默消失。
      await page.getByRole('table',{ name:'本台待入场团队' }).getByText(second).waitFor();
      await page.getByRole('table',{ name:'同级在办预约' }).getByText(first).waitFor();
    });

    await east.step('旧窗确认被当前授权拒绝',async page => {
      // 旧工作台停留在交接前的第 4 版：旧版次先被判定过期，刷新后旧岗位仍无权确认。
      const stale=await fetch(origin+'/api/operate',{
        method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':'stale-east-admit' },
        body:JSON.stringify({ action:'admit',station:'entry',desk:'east',id:first,people:2,
          note:'旧窗补确认',minute:506,sequence:4 }),
      });
      assert.equal(stale.status,409);
      assert.equal((await stale.json()).code,'stale');
      const denied=await fetch(origin+'/api/operate',{
        method:'POST',headers:{ 'Content-Type':'application/json','X-Operation-Id':'denied-east-admit' },
        body:JSON.stringify({ action:'admit',station:'entry',desk:'east',id:first,people:2,
          note:'旧窗补确认',minute:506,sequence:5 }),
      });
      assert.equal(denied.status,403);
      const payload=await denied.json();
      assert.equal(payload.code,'desk');
      // 页面上旧台已无该预约的办理入口，只在同级在办清单可见。
      await page.getByRole('table',{ name:'同级在办预约' }).getByText(first).waitFor();
      assert.equal(await action(page,'核验 '+first).count(),0);
    });

    await west.step('西台打开接手待办',async page => {
      await page.goto(origin+'/entry');
      await page.getByLabel('当前工作台').selectOption('west');
      await ready(page,5);
      await page.getByRole('table',{ name:'本台待入场团队' }).getByText(first).waitFor();
      // 交接冻结了旧台的打开动作，西台需要重新打开。
      await action(page,'打开授权待办').first().click();
      await ready(page,6);
    },true);

    await west.step('西台选择单团查看交接历史',async page => {
      const buttons=page.getByRole('button',{ name:'查交接历史' });
      await buttons.first().click();
      await page.getByRole('table',{ name:'交接经过' }).getByText('东入场台 → 西入场台').waitFor();
      await page.getByRole('table',{ name:'交接回执' }).getByText('东台临时关闭，单团正式移交西台').waitFor();
    });

    await west.step('西台按原时段人数完成入场',async page => {
      await action(page,'核验 '+first).click();
      await page.getByLabel('现场说明').fill('接手后按原预约核验');
      await page.getByLabel('现场人数').fill('2');
      await page.getByLabel('办理分钟').fill('510');
      await action(page,'确认入场').click();
      await ready(page,7);
      await page.getByText('当前没有由本台负责的待入场团队。').waitFor();
    });

    const profiles=await Promise.all([east,west].map(client => client.finish()));
    for (const profile of profiles) {
      assert.deepEqual(profile.faults,[]);
      assert.ok(profile.phases.every(row => !row.overflow));
    }

    // 资源分段记录：打开待办、选择单团、查交接历史各自的请求与体积。
    const [eastProfile,westProfile]=profiles;
    const openPhase=phaseRows(eastProfile,'东台打开授权待办');
    assert.ok(apiNames(openPhase).some(path => path.startsWith('/api/entry')));
    assert.ok(!apiNames(openPhase).includes('/api/handoff'));
    const selectPhase=phaseRows(eastProfile,'东台选择单团并正式交接');
    assert.ok(apiNames(selectPhase).includes('/api/operate'));
    const historyPhase=phaseRows(westProfile,'西台选择单团查看交接历史');
    assert.deepEqual(apiNames(historyPhase).filter(path => path === '/api/handoff'),['/api/handoff']);
    assert.equal(calls.handoff,1,'未选中的队列项不应传送详细交接记录');

    // 服务端核对：入场实际岗位、未交割预约归属与交接原据。
    const eastDesk=await (await fetch(origin+'/api/entry?desk=east')).json();
    const westDesk=await (await fetch(origin+'/api/entry?desk=west')).json();
    assert.deepEqual(eastDesk.eligible.map(row => row.id).sort(),[second,third]);
    assert.deepEqual(westDesk.eligible.map(row => row.id),[]);
    assert.ok(westDesk.others.some(row => row.id === second && row.deskTitle === '东入场台'));
    const light=westDesk.others.find(row => row.id === second);
    assert.equal('chain' in light,false,'队列行不得夹带交接明细');
    const history=await (await fetch(origin+'/api/handoff?id='+first)).json();
    assert.equal(history.deskTitle,'西入场台');
    assert.deepEqual(history.chain.map(row => row.action),['open','handoff','open','admit']);
    const record=await (await fetch(origin+'/api/record?id='+first)).json();
    assert.equal(record.admissionDeskTitle,'西入场台');
    assert.equal(record.people,2);
    const evidence=await (await fetch(origin+'/api/evidence?id='+first)).json();
    const handoff=evidence.rows.find(row => row.action === 'handoff');
    assert.equal(handoff.fromTitle,'东入场台');
    assert.equal(handoff.toTitle,'西入场台');
    const back=await (await fetch(origin+'/api/return')).json();
    assert.equal(back.eligible[0].admissionDeskTitle,'西入场台');

    // 拆包构建的初始脚本正文不超过 18 KiB，入场控制台为按需分块。
    const manifest=JSON.parse(await readFile(resolve('dist',mode,'manifest.json'),'utf8'));
    const entry=manifest.scripts.find(row => row.entry);
    if (mode === 'split') assert.ok(entry.bytes <= 18*1024,'初始脚本 '+entry.bytes+' 超出 18 KiB');
    assert.ok(!entry.sources.includes('web/entrydesk.js') || mode === 'single');
    const lazy=manifest.scripts.find(row => row.sources.includes('web/entrydesk.js'));
    if (mode === 'split') assert.ok(lazy && lazy.url.startsWith('/js/entrydesk-'));
    else assert.equal(manifest.scripts.length,1);
    const splitBytes=manifest.initial.bytes;
    return { mode,initialBytes:splitBytes,profiles,calls,evidenceRows:evidence.rows.length,
      phases:[...eastProfile.phases,...westProfile.phases].map(row => ({
        name:row.name,scripts:row.scripts.bytes,api:row.api.bytes,requests:row.api.count,
      })) };
  } finally {
    await Promise.all([east.close(),west.close()]);
    await new Promise(done => server.close(done));
  }
}

const browser=await chromium.launch({ args:['--no-sandbox','--disable-dev-shm-usage'] });
try {
  const split=await run(browser,'split');
  const single=await run(browser,'single');
  assert.equal(split.evidenceRows,single.evidenceRows);
  assert.deepEqual(split.calls,single.calls);
  assert.ok(split.initialBytes <= 18*1024);
  assert.ok(split.initialBytes < single.initialBytes);
  console.log(JSON.stringify({ chromium:browser.version(),split,single },null,2));
} finally {
  await browser.close();
}
