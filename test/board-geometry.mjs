import assert from 'node:assert/strict'

// Drawing coordinates in the approved 1440 × 822 workspace and 388 × 687 phone.
// Board 3 uses two smaller illustrative windows, so assert the panel's proportions there.
export async function verifyBoard(page, name) {
  const failures = []
  const near = (label, actual, expected, tolerance) => {
    if (!Number.isFinite(actual) || Math.abs(actual - expected) > tolerance)
      failures.push(label + ' expected ' + expected + ' ± ' + tolerance + ', got ' + actual)
  }
  const expect = (label, actual) => { if (!actual) failures.push(label) }
  const box = selector => page.locator(selector).first().boundingBox()
  const font = selector => page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  const css = (selector, property) => page.locator(selector).first().evaluate((el, prop) => getComputedStyle(el)[prop], property)
  if (name === '01-learn') {
    near('topbar height', (await box('.topbar')).height, 56, 2)
    near('brand type', await font('.topbar .workspace-brand:visible'), 25, 0.5)
    near('document title', await font('.view-heading h1'), 29, 0.5)
    near('Inspector header type', await font('.inspector-heading strong'), 18, 0.5)
    near('Explorer search left edge', (await box('.navigation .search-field')).x, 15, 2)
    near('Learn canvas top', (await box('.diagram-canvas')).y, 176, 3)
    near('Inspector Source section', (await box('.inspector .reading-block:has(> .location) > h3')).y, 429, 24)
    expect('selected write uses the operation and model in the heading', (await page.locator('.selected-effect h2').innerText()) === 'Create Booking')
    expect('framed transaction has one visible boundary label', await page.locator('.diagram-canvas .transaction-frame').count() === 1 &&
      await page.locator('.diagram-canvas [data-tone=transaction]:visible').count() === 0)
    const entry = await box('.diagram-canvas [data-tone=entry]')
    const finish = await box('.diagram-canvas [data-tone=finish]')
    const firstCheck = await box('.diagram-canvas [data-tone=check]')
    const firstStop = await box('.diagram-canvas .node-terminal')
    // Positions after the standard flowchart symbols (2026-12-01): diamonds for checks make the flow taller.
    near('start card left edge', entry.x, 483, 7)
    near('first guard top', firstCheck.y, 240, 5)
    near('stop aligns with its guard', firstStop.y + firstStop.height / 2, firstCheck.y + firstCheck.height / 2, 2)
    near('read inside the transaction', (await box('.diagram-canvas [data-tone=read]')).y, 379, 7)
    near('transactional writes', (await box('.diagram-canvas [data-tone=write]')).y, 580, 7)
    near('finish below transaction', finish.y, 694, 7)
    expect('finish stays beneath the last committed write', finish.x > entry.x + 120)
  } else if (name === '02-design') {
    near('Changes drawer top', (await box('.workspace-tools')).y, 600, 6)
    near('Changes document title', (await box('.changes-list h2')).y, 659, 12)
    near('field name input top', (await page.getByRole('region', { name: 'Planned change' }).getByLabel('Field name').boundingBox()).y, 307, 9)
    near('model field height', (await box('.react-flow__node[data-id="Booking"] .schema-fields > span')).height, 26, 4)
    if (await page.locator('html').getAttribute('data-theme') === 'mono-light') {
      expect('monochrome draft evidence uses a separate grey fill', await css('.inline-field', 'backgroundColor') === 'rgb(238, 238, 238)')
    } else {
      expect('draft evidence uses a separate blue-grey fill', await css('.inline-field', 'backgroundColor') === 'rgb(235, 241, 245)')
    }
    expect('planned fields carry a dashed border', await css('.inline-field', 'borderTopStyle') === 'dashed')
    expect('schema header separates the model from its fields', await font('.node-card[data-tone=model] strong') >= 17)
    near('editor toolbar left edge', (await box('.editor-toolbar')).x, 248, 3)
    expect('duplicate overview is outside the active field inspector', !await page.getByRole('heading', { name: 'Database summary' }).isVisible())
  } else if (name === '03-floating') {
    const panel = await box('.details-floating .inspector')
    expect('floating selection leaves the diagram visible', panel.height < 330)
    expect('floating inspector floats between canvas center and right dock', panel.x > 720 && panel.x + panel.width < 1360)
    const button = await page.getByRole('button', { name: 'Dock back', exact: true }).boundingBox()
    const citation = await box('.details-floating .inspector .location')
    expect('Dock back follows the source citation', button && citation && button.y >= citation.y + citation.height)
    const target = await box('.dock-targets [data-side=right][data-active=true]')
    expect('dragging over the right dock previews its panel space', target && target.width > 200 && target.height > 300)
  } else if (name === '04-projects') {
    const table = await box('.library-table')
    near('library column left', table.x, 112, 2)
    near('library table top', table.y, 342, 5)
    near('library search width', (await box('.projects-library .search-field')).width, 309, 3)
    near('open folder button top', (await box('.project-picker .primary')).y, 147, 5)
    near('project name type', await font('.project-record-open strong'), 18, 0.5)
    near('folder button width', (await box('.project-picker .primary')).width, 158, 3)
    near('status bar height', (await box('.workspace-status')).height, 32, 2)
  } else if (name === '05-compact-list') {
    const list = page.getByRole('region', { name: 'Steps in execution order' })
    const row = list.getByRole('button', { name: /Create a Booking row/ })
    expect('list uses the concise diagram label', (await row.innerText()).includes('Create Booking'))
    near('ordered list top', (await list.boundingBox()).y, 198, 3)
    near('row label left', (await row.boundingBox()).x, 47, 2)
    near('List heading type', await font('.workspace-step-list h2'), 15, 0.5)
  } else if (name === '05-compact-inspector') {
    const sheet = await box('.inspect-open .inspector')
    const title = await box('.selected-effect h2'), badge = await box('.selected-effect .provenance')
    expect('phone sheet shows selected step before provenance', title.y + title.height <= badge.y)
    const source = await box('.inspector .reading-block:has(> .location) > h3')
    const effect = await box('.db-effect')
    expect('source immediately follows the phone explanation', source && (!effect || effect.y > source.y))
    near('phone sheet height', sheet.height, 375, 12)
    near('phone sheet top', sheet.y, 278, 4)
    expect('footer findings still has a full touch target', (await box('.workspace-status button')).height >= 44)
    near('phone close target', (await box('.close-inspector')).width, 44, 2)
  }
  assert.equal(failures.length, 0, name + '\n' + failures.join('\n'))
}
