// External, operator-controlled test command. Only the review opens the published candidate.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

const executable=process.argv[2]
const browser=await chromium.launch(executable.startsWith('/')?{executablePath:executable}:{channel:executable})
try{
  const page=await browser.newPage()
  const {AWF_STEP,AWF_PREVIEW_URL,AWF_BUILD}=process.env
  if(AWF_STEP==='review'){
    assert.match(AWF_PREVIEW_URL,/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/$/)
    const response=await page.goto(AWF_PREVIEW_URL)
    assert.equal(response.headers()['x-awf-build'],AWF_BUILD)
  }else{
    assert.equal(AWF_STEP,'verify')
    await page.setContent(await readFile(resolve('index.html'),'utf8'))
  }
  assert.match(await page.locator('main').innerText({timeout:12000}),/^(已)?完成$/)
}finally{await browser.close()}
