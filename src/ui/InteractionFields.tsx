import { useState, type ComponentProps, type ReactNode } from 'react';
import type {
  ConditionExpr,
  ConditionRule,
  VariableDef,
  VariableMutation,
  VariableValue,
} from '../core/project';

type TextInputProps = Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange'> & {
  value: string | number;
  onCommit: (value: string) => void;
};
export function CommitInput({ value, onCommit, ...props }: TextInputProps) {
  const [rev, setRev] = useState(0);
  return (
    <input
      {...props}
      key={String(value) + ':' + rev}
      defaultValue={value}
      onBlur={(event) => {
        if (event.currentTarget.value !== String(value) && event.currentTarget.checkValidity()) {
          onCommit(event.currentTarget.value);
          setRev((n) => n + 1);
        } else {
          event.currentTarget.value = String(value);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

export function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="interaction-field">
      <span>{name}</span>
      {children}
    </label>
  );
}

export function ValueField({
  definition,
  value,
  onChange,
}: {
  definition: VariableDef;
  value: VariableValue;
  onChange: (value: VariableValue) => void;
}) {
  if (definition.type === 'boolean')
    return (
      <select
        value={String(value)}
        onChange={(event) => onChange(event.currentTarget.value === 'true')}
      >
        <option value="false">否</option>
        <option value="true">是</option>
      </select>
    );
  if (definition.type === 'enum')
    return (
      <select value={String(value)} onChange={(event) => onChange(event.currentTarget.value)}>
        {definition.options?.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    );
  return (
    <CommitInput
      type="number"
      step="any"
      required
      value={String(value)}
      onCommit={(next) => onChange(Number(next))}
    />
  );
}

const compare: Record<ConditionRule['op'], string> = {
  eq: '等于',
  neq: '不等于',
  gt: '大于',
  gte: '大于或等于',
  lt: '小于',
  lte: '小于或等于',
};
const mutations: Record<VariableMutation['op'], string> = {
  set: '设为',
  add: '增加',
  sub: '减少',
  toggle: '反转',
};
export function defaultCondition(definition: VariableDef): ConditionExpr {
  return {
    match: 'all',
    rules: [{ variableId: definition.id, op: 'eq', value: definition.initialValue }],
  };
}

function VariableSelect({
  definitions,
  id,
  onChange,
}: {
  definitions: readonly VariableDef[];
  id: string;
  onChange: (definition: VariableDef) => void;
}) {
  return (
    <select
      value={id}
      onChange={(event) => {
        const definition = definitions.find(({ id }) => id === event.currentTarget.value);
        if (definition) onChange(definition);
      }}
    >
      {definitions.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
}

export function ConditionFields({
  definitions,
  value,
  onChange,
  allowRemove = true,
}: {
  definitions: readonly VariableDef[];
  value?: ConditionExpr;
  onChange: (value: ConditionExpr | null) => void;
  allowRemove?: boolean;
}) {
  const first = definitions[0];
  if (!value)
    return (
      <button type="button" disabled={!first} onClick={() => onChange(defaultCondition(first))}>
        {first ? '添加条件' : '先创建变量'}
      </button>
    );
  const replace = (index: number, rule: ConditionRule) =>
    onChange({ ...value, rules: value.rules.map((item, i) => (i === index ? rule : item)) });
  return (
    <div className="interaction-rules">
      <Field name="匹配方式">
        <select
          value={value.match}
          onChange={(event) =>
            onChange({ ...value, match: event.currentTarget.value === 'any' ? 'any' : 'all' })
          }
        >
          <option value="all">全部满足</option>
          <option value="any">任一满足</option>
        </select>
      </Field>
      {value.rules.map((rule, index) => {
        const definition = definitions.find(({ id }) => id === rule.variableId);
        if (!definition) return null;
        const ops: ConditionRule['op'][] =
          definition.type === 'number' ? ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'] : ['eq', 'neq'];
        return (
          <fieldset key={index}>
            <legend>条件 {index + 1}</legend>
            <Field name="变量">
              <VariableSelect
                definitions={definitions}
                id={rule.variableId}
                onChange={(next) => replace(index, defaultCondition(next).rules[0])}
              />
            </Field>
            <Field name="比较">
              <select
                value={rule.op}
                onChange={(event) =>
                  replace(index, { ...rule, op: event.currentTarget.value as ConditionRule['op'] })
                }
              >
                {ops.map((op) => (
                  <option key={op} value={op}>
                    {compare[op]}
                  </option>
                ))}
              </select>
            </Field>
            <Field name="比较值">
              <ValueField
                definition={definition}
                value={rule.value}
                onChange={(next) => replace(index, { ...rule, value: next })}
              />
            </Field>
            {value.rules.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  onChange({ ...value, rules: value.rules.filter((_, i) => i !== index) })
                }
              >
                删除本条
              </button>
            )}
          </fieldset>
        );
      })}
      <div className="interaction-button-row">
        <button
          type="button"
          disabled={!first || value.rules.length >= 16}
          onClick={() =>
            onChange({ ...value, rules: [...value.rules, ...defaultCondition(first).rules] })
          }
        >
          添加规则
        </button>
        {allowRemove && (
          <button type="button" onClick={() => onChange(null)}>
            移除条件
          </button>
        )}
      </div>
    </div>
  );
}

export function MutationFields({
  definitions,
  value,
  onChange,
}: {
  definitions: readonly VariableDef[];
  value: VariableMutation;
  onChange: (value: VariableMutation) => void;
}) {
  const definition = definitions.find(({ id }) => id === value.variableId);
  if (!definition) return null;
  const ops: VariableMutation['op'][] =
    definition.type === 'number'
      ? ['set', 'add', 'sub']
      : definition.type === 'boolean'
        ? ['set', 'toggle']
        : ['set'];
  return (
    <>
      <Field name="变量">
        <VariableSelect
          definitions={definitions}
          id={value.variableId}
          onChange={(next) =>
            onChange({ ...value, variableId: next.id, op: 'set', value: next.initialValue })
          }
        />
      </Field>
      <Field name="操作">
        <select
          value={value.op}
          onChange={(event) => {
            const op = event.currentTarget.value as VariableMutation['op'];
            onChange({
              ...value,
              op,
              value: op === 'toggle' ? undefined : op === 'set' ? definition.initialValue : 1,
            });
          }}
        >
          {ops.map((op) => (
            <option key={op} value={op}>
              {mutations[op]}
            </option>
          ))}
        </select>
      </Field>
      {value.op !== 'toggle' && (
        <Field name="变更值">
          <ValueField
            definition={definition}
            value={value.value ?? definition.initialValue}
            onChange={(next) => onChange({ ...value, value: next })}
          />
        </Field>
      )}
      <Field name="每次阅读仅生效一次">
        <input
          type="checkbox"
          checked={value.once === true}
          onChange={(event) => onChange({ ...value, once: event.currentTarget.checked })}
        />
      </Field>
    </>
  );
}

export function EffectsFields({
  definitions,
  value = [],
  onChange,
}: {
  definitions: readonly VariableDef[];
  value?: VariableMutation[];
  onChange: (value: VariableMutation[]) => void;
}) {
  const first = definitions[0];
  return (
    <div className="interaction-rules">
      {value.map((mutation, index) => (
        <fieldset key={index}>
          <legend>变更 {index + 1}</legend>
          <MutationFields
            definitions={definitions}
            value={mutation}
            onChange={(next) => onChange(value.map((item, i) => (i === index ? next : item)))}
          />
          <button type="button" onClick={() => onChange(value.filter((_, i) => i !== index))}>
            删除变更
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={!first || value.length >= 16}
        onClick={() =>
          onChange([...value, { variableId: first.id, op: 'set', value: first.initialValue }])
        }
      >
        添加数值变更
      </button>
    </div>
  );
}
