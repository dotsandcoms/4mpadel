import { readFile } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

test('the event payment ledger stands alone on desktop and phone and preserves finance actions', async t => {
  const files = JSON.parse(await readFile(new URL('../admin-review-compat/paths.json',import.meta.url),'utf8'));
  const { outputFiles } = await build({
    bundle:true, write:false, outdir:'fixture', jsx:'automatic', define:{'import.meta.env':'{}'},
    plugins:[{name:'admin-review', setup(builder) {
      builder.onResolve({filter:/\/supabaseClient(?:\.js)?$/}, () => ({path:'test',namespace:'fixture'}));
      builder.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:'export const supabase = {};'}));
      builder.onLoad({filter:/\.[jt]sx?$/}, async ({path}) => {
        const file = relative(process.cwd(),path).split(sep).join('/');
        if (files.includes(file)) return {
          contents:await readFile(new URL('../admin-review-compat/' + file,import.meta.url),'utf8'),
          loader:file.endsWith('.jsx') ? 'jsx' : 'js',
        };
      });
    }}],
    stdin:{loader:'jsx',resolveDir:process.cwd(),contents:`
      import { createRoot } from 'react-dom/client';
      import './src/pages/AdminPreview.css';
      import Statement from './src/pages/admin-preview/EventIncomeStatement.jsx';
      const reg = { id:'r1', full_name:'Fictional Player', partner_name:'Fixture Partner', division:'Open' };
      const time = '2035-05-01T08:30:00Z';
      const receipts = Array.from({length:25}, (_, i) => ({
        id:i, paymentIds:[i], claims:[{metadata:{registration_id:reg.id}}], created_at:time,
        amount:250, method:'paystack', payment_method:'paystack', recipient:'4m', reference:'REF-'+i,
      }));
      const settlement = {
        issues:[], cashHistory:{issues:[],grossEntryFees:6250,entryFeesRefunded:0,refundReserve:0},
        receiptRows:receipts, allocations:[], processedRefundRows:[], reservedRefundRows:[], payoutRows:[],
        grossEntryFees:6250, commission:312.50, organiserRetained:0, refundFundingAdjustment:0,
      };
      const data = { event:{id:1}, platform:true, registrations:[reg], refunds:[], settlement, payments:[
        { id:101, payment_type:'event_entry_fee', status:'processing', created_at:'2035-05-02', amount:250,
          payment_method:'paystack', metadata:{email:'averylongfictionalplayeremailaddress@example.test',division:'Mixed'} },
      ]};
      createRoot(document.querySelector('main')).render(<Statement eventId={1} read={async()=>data}
        onRegistration={record=>{window.selected = record.id;}} />);
    `},
  });
  const browser = await puppeteer.launch({headless:true,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setRequestInterception(true);
  const url = 'https://ledger.fixture.invalid/';
  page.on('request', request => request.url() === url ? request.respond({
    contentType:'text/html', body:'<!doctype html><style>body{margin:0}.ap-root{display:block!important;padding:12px}</style><div class="ap-root"><main></main></div>',
  }) : request.abort());
  await page.goto(url);
  await page.addStyleTag({content:outputFiles.find(file => file.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(file => file.path.endsWith('.js')).text});
  assert.deepEqual(errors,[]);
  const ledger = '.ap-event-ledger';
  const search = ledger + ' input[type=search]';
  await page.waitForSelector(search,{timeout:5000});
  for (const width of [320,390,820,1280]) {
    await page.setViewport({width,height:850});
    const layout = await page.$eval(ledger, el => ({
      fits:el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('td')].every(td => td.scrollWidth <= td.clientWidth + 1),
      search:el.querySelector('input').clientWidth,
      rows:el.querySelectorAll('tbody tr').length,
      secondary:getComputedStyle(el.querySelector('td small')).display,
    }));
    assert(layout.fits, 'Ledger overflows at ' + width);
    assert(layout.search > 200);
    assert.equal(layout.rows,25);
    assert.equal(layout.secondary,'block');
  }
  const text = () => page.$eval(ledger, el => el.innerText);
  assert.match(await text(), /Event entry fee .* Checkout not completed/);
  await page.$eval(ledger + ' .el-player button', button => button.click());
  assert.equal(await page.evaluate(() => window.selected),'r1');
  await page.$eval(ledger + ' nav button:last-child', button => button.click());
  assert.match(await text(),/Platform Fee/);
  await page.type(search,'Mixed');
  assert.equal((await page.$$(ledger + ' tbody tr')).length,1);
  assert.match(await text(),/Processing/i);
  await page.type(search,'nonexistent');
  assert.match(await text(),/No payment ledger records/);
  assert.deepEqual(errors,[]);
});
