import { tr, useLocale, getLocale, systemText, formatClock } from "./i18n";
import type { Telemetry } from './model';
export function RunMetrics({ value, mode, }: {
    value?: Telemetry;
    mode: string;
}) {
    useLocale();
    if (!value)
        return null;
    const queue = (value.statuses.ready || 0) + value.models.queued;
    return (<section className="runtime-metrics" aria-label={tr("Run load")}>
      <div>
        <span>{tr("Executing")}</span>
        <strong>
          {value.executing}
          <small> / {value.executionLimit}</small>
        </strong>
        <p>{tr("Peak")}{value.peakExecuting ?? '—'}{tr(" execution processes")}</p>
      </div>
      <div>
        <span>{tr("Waiting to execute")}</span>
        <strong>
          {queue}
          <small>{tr(" items")}</small>
        </strong>
        <p>{tr("Plus ")}{(value.statuses.waiting || 0) + (value.statuses.blocked || 0)}{' '}{tr(" awaiting dependencies or human input")}</p>
      </div>
      <div>
        <span>{mode === 'harness' ? tr("Model returned") : tr("Model calls")}</span>
        <strong>
          {value.models.instrumented ? value.models.completed : '—'}
          <small>{tr(" times")}</small>
        </strong>
        <p>
          {value.models.instrumented
            ? tr("{0} active \u00B7 {1} queued \u00B7 Limit {2}", [value.models.active, value.models.queued, value.models.limit]) : tr("This historical run has no call metrics")}
        </p>
      </div>
      <div>
        <span>{tr("Task reassignments")}</span>
        <strong>
          {value.retries}
          <small>{tr(" times")}</small>
        </strong>
        <p>{tr("Unexpected exit")}{value.faults}{tr(" \u00B7 Model call failures: ")}{value.models.failed}{tr(" times")}</p>
      </div>
      <footer>
        <span>
          {value.teams}{tr(" teams \u00B7 ")}{value.tasks}{tr(" tasks")}</span>
        <span>{tr("Model response P95")}{' '}
          {value.models.p95Ms === null
            ? '—'
            : (value.models.p95Ms / 1000).toFixed(1) + tr(" seconds")}
        </span>
      </footer>
    </section>);
}
