import {realpath} from 'node:fs/promises';
import {resolve,relative,dirname,isAbsolute,sep} from 'node:path';

const readTools=new Set(['read','read_image','glob','grep','working_directory']);
const writeTools=new Set(['write','edit','apply_patch']);
const shellTools=new Set(['pwsh','bash','exec_command']);
const reads=new Set(['web_fetch','web_search','skill','list_mcp_resources','list_mcp_resource_templates','read_mcp_resource','get_goal','job_list','job_output','list_agents','wait_agent','ask_user_question','present','todo_write','send_message','subagent','subagent_fork','create_goal','update_goal','workflow','job_kill']);
const inside=(root,path)=>{const r=relative(root,path);return r===''||r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r);};
async function physical(path){
 let current=resolve(path),tail=[];
 for(;;){try{return resolve(await realpath(current),...tail.reverse());}catch(error){if(error.code!=='ENOENT')throw error;const parent=dirname(current);if(parent===current)throw error;tail.push(current.slice(parent.length).replace(/^[/\\]+/,''));current=parent;}}
}
const deny=reason=>({kind:'deny',reason});

/** Application role/material bounds layered through official tool policy hooks. */
export async function authorizeNativeScope(scope,call){
 if(call.name.startsWith('mcp__hive__'))return {kind:'allow'}; // MCP checks its exact grant again at dispatch.
 const args=call.args||{},cwd=call.cwd||scope.workingDirectory;
 if(typeof cwd!=='string'||!isAbsolute(cwd))return deny('The current native working directory is not verified.');
 const allowedRead=await Promise.all((scope.readRoots||[]).map(physical)),allowedWrite=await Promise.all((scope.writeRoots||[]).map(physical)),immutable=await Promise.all((scope.readOnlyRoots||[]).map(physical));
 const canRead=path=>allowedRead.some(r=>inside(r,path)),canWrite=path=>allowedWrite.some(r=>inside(r,path));
 const full=scope.main&&scope.preset==='danger-full-access';
 if(call.name==='apply_patch')return scope.main?full?{kind:'allow'}:{kind:'ask',reason:'Allow this native patch once?'}:deny('Use explicit native file operations inside this task candidate or working copy.');
 if(['read','read_image','write','edit'].includes(call.name)&&typeof(args.file_path??args.path)!=='string')return deny('This native file operation has no explicit target path.');
 const pathValue=readTools.has(call.name)||writeTools.has(call.name)?args.file_path??args.path??args.cd??cwd:args.workdir??args.cwd??cwd;
 if(typeof pathValue!=='string')return deny('This native file operation has no valid path.');
 let target;try{target=await physical(resolve(cwd,pathValue));}catch{return deny('The native path cannot be verified.');}
 if(writeTools.has(call.name)){
  if(scope.readOnly||!scope.main&&!scope.toolIds?.includes('file.write'))return deny('This discussion or task does not grant file writes.');
  if(immutable.some(r=>inside(r,target)))return deny('Source material and read-only connected copies cannot be modified.');
  if(canWrite(target)||full)return {kind:'allow'};
  return scope.main?{kind:'ask',reason:'Allow this file change outside the current working copy: '+target}:deny('This file is outside the task candidate and working-copy directories.');
 }
 if(readTools.has(call.name)){
  if(canRead(target)||full)return {kind:'allow'};
  return scope.main?{kind:'ask',reason:'Allow access outside the current task sources: '+target}:deny('This file belongs to an unshared workspace or source.');
 }
 if(shellTools.has(call.name)){
  if(scope.readOnly||!scope.main&&!scope.toolIds?.includes('terminal.run'))return deny('This discussion or task does not grant command execution.');
  if(scope.allowCommands===false)return deny('Commands are disabled for this connected project. Manage its local permissions first.');
  if(!canWrite(target)&&!full)return scope.main?{kind:'ask',reason:'Allow this command outside the current working copy: '+target}:deny('The command working directory is outside this task.');
  // Commands are confined by the official shell executor. Never infer file
  // safety by parsing an arbitrary command string.
  return {kind:'allow'};
 }
 if(!scope.main&&['subagent','subagent_fork'].includes(call.name)&&!canRead(target))return deny('Native children must use the same authorized workspace.');
 if(scope.main){if(['plugin_manager','schedule_create','schedule_edit'].includes(call.name)&&!full)return {kind:'ask',reason:'Allow this native runtime or schedule change once?'};return {kind:'allow'};}
 return reads.has(call.name)?{kind:'allow'}:deny('This native capability is not granted to the current task role.');
}
