import {Network,MessagesSquare,ArrowRight} from 'lucide-react';
import {tr} from '../i18n';
export function ProjectCollaborationHome({hasWork,onTeams,onSources}:{hasWork:boolean;onTeams:()=>void;onSources:()=>void}){
 return <section className="hu-project-home"><div className="hu-home-icon"><Network size={28}/></div><small>{tr('A shared space, ready to work')}</small><h3>{hasWork?tr('Choose a work to follow its hive'):tr('Collaboration starts with a conversation')}</h3><p>{tr('Browse real teams and sources, or invite a read-only discussion. Opening this space does not start a model.')}</p><div><button onClick={onTeams}><MessagesSquare size={15}/>{tr('Talk with a team')}<ArrowRight size={14}/></button><button onClick={onSources}>{tr('Browse project sources')}</button></div></section>;
}
