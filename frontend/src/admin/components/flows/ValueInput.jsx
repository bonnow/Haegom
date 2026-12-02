import { useId } from 'react';

/**
 * A value box — free text, but it suggests the {{ }} references that are available here,
 * so the administrator never has to remember their names.
 */
export default function ValueInput({ value, onChange, suggestions = [], placeholder, multiline = false, disabled, invalid }) {
  const listId = useId();
  const common = {
    value: value === undefined || value === null ? '' : String(value),
    onChange: (e) => onChange(e.target.value),
    placeholder,
    disabled,
    list: listId,
    className: `skl-value ${invalid ? 'invalid' : ''}`,
    spellCheck: false,
  };
  return (
    <>
      {multiline ? <textarea {...common} rows={3} /> : <input {...common} type="text" />}
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s.value} value={s.value}>
            {s.hint}
          </option>
        ))}
      </datalist>
    </>
  );
}
