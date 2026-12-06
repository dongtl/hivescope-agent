/** Follow the same inspections menu as a person; legacy records still expose their original tabs. */
export async function clickWorkTab(page,options){
 const tab=page.getByRole('tab',options);
 if(!await tab.isVisible())await page.locator('.hu-more>button').click();
 const id=await tab.getAttribute('data-work-tab-id');
 await tab.click();
 if(id)await page.waitForFunction(id=>document.querySelector('[data-work-tab]')?.getAttribute('data-work-tab')===id,id);
}
