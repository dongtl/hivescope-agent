import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
export const restoreMarker='.hivescope-restore-incomplete.json';
export function acquireDataOwnership(dataDir,{allowIncomplete=false}={}){
 const file=join(dataDir,'coordinator.sqlite');if(existsSync(file)&&(!lstatSync(file).isFile()||lstatSync(file).isSymbolicLink()))throw Object.assign(Error('Unsafe coordinator path'),{code:'DATA_DIRECTORY_UNSAFE'});
 const owner=new DatabaseSync(file);
 try{owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE;');if(!allowIncomplete&&existsSync(join(dataDir,restoreMarker)))throw Object.assign(Error('Restore is incomplete; retain this directory and restore into a new empty root.'),{code:'RESTORE_INCOMPLETE'});return owner;}
 catch(error){owner.close();if(error.errcode===5)throw Object.assign(Error('已有蜂巢服务在使用该数据目录'),{code:'DATA_DIRECTORY_BUSY'});throw error;}
}
