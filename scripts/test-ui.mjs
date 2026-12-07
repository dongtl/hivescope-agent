import {execFileSync} from 'node:child_process';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const scripts=['routing-browser','partial-replies-browser','effect-review-browser','markdown-browser','permissions-browser','project-workspace-browser','project-interactions-browser','project-review-browser','conversation-browser','local-workspace-browser','large-files-browser','workspace-management-browser','workspace-browser','unified-review-browser','bilingual-browser','bilingual-workbench-browser','bilingual-review-browser','unified-hive-browser','unified-hive-scale-browser','unified-outputs-browser','unified-responsive-browser','unified-replay-attention-browser'];
for(const name of scripts){
 console.log('\nUI fixture: '+name);
 execFileSync(process.execPath,['tests/'+name+'.mjs'],{cwd:root,env:process.env,stdio:'inherit',windowsHide:true,timeout:180000});
}
console.log('All isolated UI fixture flows passed. Provider validation runs separately.');
