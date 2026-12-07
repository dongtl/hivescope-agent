import {createBackup,verifyBackup,restoreBackup,resolveBackupDataDir} from '../server/operations/backup.mjs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadEnvFile} from 'node:process';
import {randomUUID} from 'node:crypto';
const args=process.argv.slice(2),command=['backup','verify','restore'].includes(args[0])?args.shift():'backup',options={};let label='backup';
try{
 for(let i=0;i<args.length;i++){const flag=args[i];if(['--data-dir','--output','--bundle'].includes(flag)){if(!args[i+1]||args[i+1].startsWith('--'))throw Error('Missing value for '+flag);options[flag.slice(2)]=args[++i];}else if(['--apply','--dry-run'].includes(flag)){if(options.apply!==undefined)throw Error('Choose either --apply or --dry-run');options.apply=flag==='--apply';}else if(!flag.startsWith('-')&&command==='backup'&&label==='backup')label=flag;else throw Error('Unknown argument: '+flag);}
 const allowed=command==='backup'?['data-dir','output']:command==='restore'?['data-dir','bundle','apply']:['bundle'];for(const flag of Object.keys(options))if(!allowed.includes(flag))throw Error('Unsupported option for '+command+': '+flag);
 if(command!=='verify'&&!options['data-dir']&&!process.env.HIVE_DATA_DIR){try{loadEnvFile(process.env.HIVE_ENV_FILE||resolve(dirname(fileURLToPath(import.meta.url)),'..','.env'));}catch(error){if(error.code!=='ENOENT'||process.env.HIVE_ENV_FILE)throw error;}}
 const dataDir=resolveBackupDataDir({dataDir:options['data-dir']});let result;
 if(command==='verify'){if(!options.bundle)throw Error('verify requires --bundle');const {manifest,...summary}=await verifyBackup({bundle:options.bundle});result={...summary,backupId:manifest.id};}
 else if(command==='restore'){if(!options.bundle)throw Error('restore requires --bundle');result=await restoreBackup({bundle:options.bundle,dataDir,dryRun:options.apply!==true});}
 else{if(!/^[A-Za-z0-9_-]{1,80}$/.test(label))throw Error('Backup label must contain only letters, numbers, underscores or hyphens');result=await createBackup({dataDir,destination:options.output||join(dirname(dataDir),'hivescope-backups','hive-'+label+'-'+Date.now()+'-'+randomUUID())});}
 console.log(JSON.stringify(result));
}catch(error){console.error(JSON.stringify({code:error.code||'BACKUP_COMMAND_FAILED',error:error.message}));process.exitCode=1;}
