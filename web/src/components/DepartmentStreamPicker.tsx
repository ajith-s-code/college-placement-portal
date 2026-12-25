export interface DepartmentOption {
  id: number;
  code: string;
  name: string;
  stream: 'aided' | 'unaided';
}

export interface DepartmentStreamPickerProps {
  departments: DepartmentOption[];
  selectedIds: number[];
  onChange: (nextIds: number[]) => void;
}

function StreamGroup({
  label,
  courses,
  selectedIds,
  onToggle,
  onToggleAll,
}: {
  label: string;
  courses: DepartmentOption[];
  selectedIds: number[];
  onToggle: (id: number) => void;
  onToggleAll: (groupCourses: DepartmentOption[], allSelected: boolean) => void;
}) {
  if (courses.length === 0) return null;
  const selectedInGroup = courses.filter((c) => selectedIds.includes(c.id)).length;
  const allSelected = selectedInGroup === courses.length;

  return (
    <fieldset className="space-y-2 border border-rule bg-surface-alt p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <legend className="text-sm font-bold text-ink">
          {label} ({selectedInGroup}/{courses.length} selected)
        </legend>
        <button
          type="button"
          onClick={() => onToggleAll(courses, allSelected)}
          className="min-h-[32px] rounded-[2px] border border-ink bg-paper px-2.5 py-0.5 text-xs font-semibold text-ink hover:bg-rule/40"
        >
          {allSelected ? `Clear ${label.toLowerCase()}` : `Select all ${label.toLowerCase()}`}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {courses.map((course) => {
          const checked = selectedIds.includes(course.id);
          return (
            <label
              key={course.id}
              title={`${course.code} — ${course.name}`}
              className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-[2px] border px-2.5 py-1 text-xs font-semibold ${
                checked
                  ? 'border-board bg-board text-paper'
                  : 'border-ink/30 bg-paper text-ink hover:bg-rule/30'
              }`}
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={checked}
                onChange={() => onToggle(course.id)}
              />
              <span>{course.name}</span>
              <span className={checked ? 'text-paper/80' : 'text-slate-muted'}>
                ({course.code})
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function DepartmentStreamPicker({
  departments,
  selectedIds,
  onChange,
}: DepartmentStreamPickerProps) {
  const aided = departments.filter((d) => d.stream === 'aided');
  const unaided = departments.filter((d) => d.stream === 'unaided');

  const handleToggle = (id: number) => {
    onChange(
      selectedIds.includes(id)
        ? selectedIds.filter((existing) => existing !== id)
        : [...selectedIds, id],
    );
  };

  const handleToggleAll = (groupCourses: DepartmentOption[], allSelected: boolean) => {
    const groupIds = new Set(groupCourses.map((c) => c.id));
    if (allSelected) {
      onChange(selectedIds.filter((id) => !groupIds.has(id)));
    } else {
      onChange(Array.from(new Set([...selectedIds, ...groupCourses.map((c) => c.id)])));
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-ink">
        Eligible courses ({selectedIds.length} selected)
      </p>
      <StreamGroup
        label="Aided"
        courses={aided}
        selectedIds={selectedIds}
        onToggle={handleToggle}
        onToggleAll={handleToggleAll}
      />
      <StreamGroup
        label="Unaided"
        courses={unaided}
        selectedIds={selectedIds}
        onToggle={handleToggle}
        onToggleAll={handleToggleAll}
      />
    </div>
  );
}
