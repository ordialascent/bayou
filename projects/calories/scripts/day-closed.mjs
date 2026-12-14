// CAL-2: has David already closed the day the new meal belongs to?
// Passes on today's budget, and for a closed day what David reported against what is true now.
export default ({ written, db, today }) => {
  const meal = written.meals?.at(-1)
  if (!meal) throw new Error('no meal was saved in this run. Save one row to meals, then call next again.')

  const day = db.days.get(meal.day)
  const now = db.days.get(today)
  const out = {
    closed: Boolean(day.closed),
    meal: { day: meal.day, description: meal.description, kcal: meal.kcal, protein_g: meal.protein_g },
    today: {
      day: today,
      kcal: now.kcal,
      budget: now.budget,
      remaining: now.remaining,
      protein_g: now.protein_g,
      protein_target: now.protein_target,
    },
  }
  if (out.closed) {
    out.reported = { kcal: day.snapshot?.kcal, debt: day.snapshot?.debt }
    out.now = { kcal: day.kcal, debt: day.debt }
  }
  return out
}
