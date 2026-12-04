import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import { ArrowRight, CheckCircle2, Download, GitBranch, PackageCheck, } from 'lucide-react';
import type { Run, Task } from './model';
import type { Inspect } from './Overview';
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
type Assignment = {
    name: string;
    ids: string[];
};
const assignment = (v: unknown): v is Assignment => record(v) && typeof v.name === 'string' && strings(v.ids);
function summarize(task: Task, r: Run, inspect: Inspect) {
    const result = task.result;
    if (!record(result))
        return null;
    switch (task.kind) {
        case 'split': {
            const groups = result.groups;
            if (!Array.isArray(groups) || !groups.length || !groups.every(assignment))
                return null;
            const modules = new Map(r.tasks.filter((t) => t.moduleId).map((t) => [t.moduleId, t]));
            return (<div className="artifact-groups">
          {groups.map((g) => (<div key={g.name} className="artifact-group">
              <div>
                <GitBranch size={14}/>
                <strong>{g.name}</strong>
                <small>{g.ids.length}{tr(" modules")}</small>
              </div>
              <ul>
                {g.ids.map((id) => {
                        const member = modules.get(id);
                        return (<li key={id}>
                      {member ? (<button onClick={() => inspect({ type: 'task', id: member.id })} title={id}>
                          {member.name}
                          <ArrowRight size={11}/>
                        </button>) : (<code>{id}</code>)}
                    </li>);
                    })}
              </ul>
            </div>))}
        </div>);
        }
        case 'brief-plan': {
            const steps = result.steps;
            if (!Array.isArray(steps))
                return null;
            return (<div className="artifact-reading">
          {steps.map((s, i) => record(s) && strings(s.team) && typeof s.title === 'string' ? (<p key={i}>
                <b>{s.team.join(' / ')}</b> · {s.title}
              </p>) : null)}
        </div>);
        }
        case 'brief-work':
        case 'brief-report':
            return typeof result.body === 'string' ? (<div className="artifact-reading">
          <strong>{String(result.title || task.name)}</strong>
          <p>{result.body}</p>
        </div>) : null;
        case 'plan': {
            if (!strings(result.teams) || typeof result.note !== 'string')
                return null;
            return (<div className="artifact-reading">
          <p>{result.note}</p>
          <div className="artifact-tags">
            {result.teams.map((id) => {
                    const team = r.teams.find((g) => g.id === id);
                    return team ? (<button key={id} onClick={() => inspect({ type: 'team', id })}>
                  {team.name}
                  <ArrowRight size={11}/>
                </button>) : (<code key={id}>{id}</code>);
                })}
          </div>
        </div>);
        }
        case 'contract': {
            if (typeof result.from !== 'string' ||
                typeof result.to !== 'string' ||
                typeof result.factor !== 'number')
                return null;
            return (<div className="artifact-reading">
          <div className="field-migration">
            <code>{result.from}</code>
            <ArrowRight size={15}/>
            <code>{result.to}</code>
          </div>
          <p>{tr("New value / original value: ")}<b>{result.factor}</b>{tr("\u00D7.")}</p>
        </div>);
        }
        case 'module': {
            if (typeof result.id !== 'string' || !record(result.config))
                return null;
            return (<div className="artifact-reading">
          <strong>{tr("Module")}<code>{result.id}</code>
          </strong>
          <dl className="config-fields">
            {Object.entries(result.config).map(([field, value]) => (<div key={field}>
                <dt>{field}</dt>
                <dd>
                  {typeof value === 'string' ? value : JSON.stringify(value)}
                </dd>
              </div>))}
          </dl>
        </div>);
        }
        case 'docs':
            return typeof result.text === 'string' ? (<p className="artifact-prose">{result.text}</p>) : null;
        case 'verify': {
            if (typeof result.checked !== 'number' || result.passed !== true)
                return null;
            return (<div className="artifact-verification">
          <CheckCircle2 size={21}/>
          <div>
            <strong>{tr("Checked")}{result.checked}{tr(" modules")}</strong>
            <p>{tr("Configuration conversion, output counts and documentation examples passed the checks.")}</p>
          </div>
        </div>);
        }
        default:
            return null;
    }
}
export function Delivery({ task, r, inspect, }: {
    task: Task;
    r: Run;
    inspect: Inspect;
}) {
    useLocale();
    const summary = summarize(task, r, inspect);
    return (<section className="panel delivery">
      <div className="section-head">
        <div className="section-title">
          <span className="section-icon">
            <PackageCheck size={16}/>
          </span>
          <h2>{tr("Accepted deliverables")}</h2>
        </div>
        <a className="link" href={'/api/runs/' + r.id + '/artifacts/' + task.id} download>
          <Download size={13}/>{tr("Download JSON")}</a>
      </div>
      {summary}
      <details className="raw-delivery" open={!summary}>
        <summary>{tr("View original deliverable content")}</summary>
        <pre>{JSON.stringify(task.result, null, 2)}</pre>
      </details>
    </section>);
}
