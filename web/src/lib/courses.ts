/**
 * Removes a trailing "(Aided)" or "(Unaided)" suffix when a course is rendered
 * inside a stream group heading that already identifies its stream.
 */
export function formatCourseInGroup(name: string): string {
  return name.replace(/\s*\((Aided|Unaided)\)\s*$/i, '').trim();
}

/**
 * Formats a course name when shown without a group heading.
 * Ensures the two B.Sc. Computer Science courses always show Aided or Unaided.
 */
export function formatCourseStandalone(course: {
  name: string;
  stream?: 'aided' | 'unaided';
}): string {
  if (/\((Aided|Unaided)\)\s*$/i.test(course.name)) {
    return course.name.trim();
  }
  if (course.stream && /computer science/i.test(course.name)) {
    const label = course.stream === 'aided' ? 'Aided' : 'Unaided';
    return `${course.name.trim()} (${label})`;
  }
  return course.name.trim();
}
