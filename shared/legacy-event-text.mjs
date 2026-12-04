import {normalizeLocale,localizeSystemText} from './i18n.mjs';
// Anchored, event-kind-specific templates. Captured names/reasons remain original.
const templates=[
 ['run.created','蜂巢已接收目标，分配 {0} 个同时在线名额','Goal received; allocated {0} online slots'],
 ['run.recovered','蜂巢服务已恢复，继续处理未交付任务','Service restored; continuing unfinished work'],
 ['run.paused','操作者暂停了蜂群','Operator paused the swarm'],
 ['run.resumed','操作者恢复了蜂群调度','Operator resumed swarm scheduling'],
 ['run.goal_changed','操作者更新目标，影响 {0} 项工作','Operator changed the goal; {0} work items affected'],
 ['run.goal_review','蜂后正在核对目标调整','Queen is checking the goal change'],
 ['team.reopened','{0}收到协作请求，恢复工作','{0}: resumed after a collaboration request'],
 ['team.created','{0}组建了{1}','{0} formed {1}'],
 ['team.succeeded','{0}接任{1}负责人','{0} took over leadership of {1}'],
 ['team.closed','{0}完成交付并解散','{0}: delivered and disbanded'],
 ['team.paused','{0}已暂停','{0}: paused'],
 ['team.resumed','{0}恢复调度','{0}: scheduling resumed'],
 ['team.budget','{0}调整下级共享名额','{0}: adjusted shared child-team capacity'],
 ['team.budget','{0}获准使用 {1} 个在线名额','{0}: granted {1} online slots'],
 ['team.budget','{0}获得初始在线名额','{0}: initial online capacity granted'],
 ['bee.joined','{0}加入{1}','{0} joined {1}'],
 ['bee.moved','{0}临时加入{1}','{0} temporarily joined {1}'],
 ['bee.returned','{0}归还给{1}','{0} returned to {1}'],
 ['bee.lost','{0}异常退出 · {1}','{0}: unexpected exit · {1}'],
 ['bee.retired','{0}正常收工 · {1}','{0}: finished · {1}'],
 ['task.created','{0}，等待前置交付','{0}: awaiting prerequisite delivery'],
 ['task.created','{0}已进入任务队列','{0}: queued'],
 ['task.held','{0}需要人工确认','{0}: human confirmation required'],
 ['task.held','{0}被手动挂起','{0}: manually held'],
 ['task.released','{0}已解除人工挂起','{0}: manual hold released'],
 ['task.answered','操作者回答了「{0}」的问题','Operator answered the question for {0}'],
 ['task.ready','{0}可以开始','{0}: ready to start'],
 ['task.started','{0}开始“{1}”','{0} started “{1}”'],
 ['task.reassigned','{0}接手“{1}”','{0} took over “{1}”'],
 ['task.progress','{0}已读取“{1}”的输入','{0} read the inputs for “{1}”'],
 ['task.dependencies','{0}更新前置交付','{0}: prerequisites updated'],
 ['task.moved','{0}转交给{1}','{0} transferred to {1}'],
 ['task.staffed','{0}得到临时成员支持','{0}: temporary member support granted'],
 ['task.cancelled','{0}已停止','{0}: stopped'],
 ['task.interrupted','{0}随蜂群暂停','{0}: paused with the swarm'],
 ['task.review_queued','{0}等待协调名额','{0}: awaiting coordination capacity'],
 ['task.coordination_queued','{0}等待协调名额','{0}: awaiting coordination capacity'],
 ['task.decomposed','{0}新增 {1} 项协作工作','{0}: added {1} collaboration tasks'],
 ['task.invalidated','返工影响 {0} 项任务，旧交付已保留在版本历史','Rework affected {0} tasks; prior deliveries remain in version history'],
 ['task.delivered','{0}已给出处理决定','{0}: decision submitted'],
 ['task.delivered','{0}已交付并通过检查','{0}: delivered and passed checks'],
 ['fact.published','{0}已共享给依赖它的团队','{0}: shared with dependent teams'],
];
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const patterns=templates.map(([kind,source,en])=>{const order=[];let cursor=0,expression='^';for(const token of source.matchAll(/\{(\d+)\}/g)){expression+=escape(source.slice(cursor,token.index))+'([\\s\\S]*?)';order.push(Number(token[1]));cursor=token.index+token[0].length;}return {kind,en,order,regex:new RegExp(expression+escape(source.slice(cursor))+'$')};});
export function legacyEventText(event,locale='en'){
 const original=event?.message??'';if(normalizeLocale(locale)==='zh-CN'||event?.kind==='chat.message'||event?.kind==='task.question')return original;
 for(const item of patterns){if(item.kind!==event?.kind)continue;const match=item.regex.exec(original);if(match){const values=[];item.order.forEach((index,i)=>values[index]=match[i+1]);return item.en.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]);}}
 // Exact known system messages only; never translate arbitrary/unknown kinds.
 return templates.some(x=>x[0]===event?.kind)?localizeSystemText(original,locale):original;
}
