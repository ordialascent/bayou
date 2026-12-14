// CAL-6: close today, store a snapshot of its numbers and pass them on to David.
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const average = (rows) => (rows.length ? Math.round(rows.reduce((sum, r) => sum + r.kcal, 0) / rows.length) : null)

export default ({ db, today, now }) => {
  const day = db.days.get(today)
  if (day.closed) return { already_closed: true, day: today }

  const logged = (from, to) => db.days.find({ 'day >': from, 'day <=': to, 'meals >': 0 })
  const avg7 = average(logged(shift(today, -7), today))
  const before = average(logged(shift(today, -14), shift(today, -7)))
  const change = avg7 != null && before != null ? avg7 - before : null

  const snapshot = {
    day: today,
    kcal: day.kcal,
    budget: day.budget,
    over_budget: day.kcal - day.budget,
    protein_g: day.protein_g,
    protein_target: day.protein_target,
    meals: day.meals,
    debt: day.debt,
  }
  db.days.update(today, { closed: true, closed_at: now, snapshot })

  return {
    ...snapshot,
    avg_7_days: avg7,
    trend: change == null ? 'not enough data' : change > 25 ? 'rising' : change < -25 ? 'falling' : 'flat',
    avg_change_vs_previous_7_days: change,
  }
}
