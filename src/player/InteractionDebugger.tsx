import type { VariableDef, VariableValue } from '../core/project';
import type { InteractionSession } from '../core/interaction-runtime';

export function InteractionDebugger({
  definitions,
  session,
  onChange,
  onReset,
}: {
  definitions: readonly VariableDef[];
  session: InteractionSession;
  onChange: (definition: VariableDef, value: VariableValue) => void;
  onReset: () => void;
}) {
  return (
    <details className="interaction-debugger">
      <summary>调试数值</summary>
      <div className="interaction-debugger-body">
        {definitions.map((definition) => {
          const value = session.variables[definition.id];
          return (
            <label key={definition.id}>
              {definition.name}
              {definition.type === 'boolean' ? (
                <input
                  type="checkbox"
                  checked={value === true}
                  onChange={(event) => onChange(definition, event.currentTarget.checked)}
                />
              ) : definition.type === 'enum' ? (
                <select
                  value={String(value)}
                  onChange={(event) => onChange(definition, event.currentTarget.value)}
                >
                  {definition.options?.map((option) => (
                    <option key={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  step="any"
                  min={definition.min}
                  max={definition.max}
                  key={String(value)}
                  defaultValue={String(value ?? 0)}
                  onBlur={(event) => {
                    const num = event.currentTarget.valueAsNumber;
                    if (!Number.isFinite(num)) {
                      event.currentTarget.value = String(value ?? 0);
                      return;
                    }
                    onChange(definition, num);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              )}
            </label>
          );
        })}
        <button type="button" onClick={onReset}>
          重置全部变量
        </button>
        {!!session.trace.length && (
          <ol aria-label="最近触发轨迹">
            {session.trace
              .slice(-10)
              .reverse()
              .map(({ at, summary }) => (
                <li key={at}>{summary}</li>
              ))}
          </ol>
        )}
      </div>
    </details>
  );
}
