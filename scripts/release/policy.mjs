const rootFiles=new Set(['.gitattributes','.gitignore','LICENSE','NOTICE','package.json','package-lock.json','requirements.txt','requirements-local.txt','tsconfig.json','vite.config.mjs','README.md','README.zh-CN.md','CLA.md','CLA.zh-CN.md','COMMERCIAL-LICENSE.md','COMMERCIAL-LICENSE.zh-CN.md','COMMUNITY_PERMISSION.md','COMMUNITY_PERMISSION.zh-CN.md','CONTRIBUTING.md','CONTRIBUTING.zh-CN.md','SECURITY.md','SECURITY.zh-CN.md','THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.zh-CN.md']);
const sourceRoots=new Set(['.github','server','shared','web','scripts','tests','examples','config','docs','third_party']);
export function publishablePath(value,{directory=false}={}){
 if(typeof value!=='string'||!value||value.includes('\\')||value.startsWith('/')||/^[a-z]:/i.test(value))return false;
 const parts=value.split('/');if(parts.some(part=>!part||part==='.'||part==='..'))return false;
 if(parts.some(part=>part.toLowerCase()==='hivescope-backups'||['.git','.worktrees','node_modules','.venv','data','dist','__pycache__','.superpowers','.ssh','.aws'].includes(part)))return false;
 if(parts.some(part=>/^(?:\.env|\.netrc$|\.npmrc$|\.pypirc$|id_rsa|credentials(?:\.|$))/i.test(part)))return false;
 if(value==='design'||value.startsWith('design/')||value==='docs/superpowers'||value.startsWith('docs/superpowers/'))return false;
 if(/\.(?:exe|dll|pyd|node|wasm|sqlite(?:-wal|-shm)?|db|pem|key|p12|log|pen|zip|tgz|tar|gz)$/i.test(value))return false;
 if(/\.(?:png|jpe?g|gif|webp|svg)$/i.test(value)&&!value.startsWith('docs/images/'))return false;
 if(directory)return sourceRoots.has(parts[0]);
 if(parts.length===1)return rootFiles.has(value);
 if(!sourceRoots.has(parts[0]))return false;
 if(value.startsWith('third_party/licenses/'))return /(?:^|\/)[^/]*(?:LICENSE|NOTICE|COPYING)[^/]*$/i.test(value);
 if(value.startsWith('docs/images/'))return /\.(?:png|jpe?g|gif|webp|svg)$/i.test(value);
 if(parts[0]==='config')return value==='config/env.example';
 if(parts[0]==='.github')return /\.(?:md|yml|yaml)$/.test(value)||value==='.github/CODEOWNERS';
 if(['docs','third_party'].includes(parts[0]))return /\.(?:md|json)$/.test(value);
 return /\.(?:mjs|cjs|js|ts|mts|cts|tsx|py|css|html|json|csv|txt|md|sql)$/.test(value);
}
