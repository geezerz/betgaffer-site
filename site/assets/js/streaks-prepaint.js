// Runs first thing in <body> (a classic script, so the first paint is already right): on a desktop the streak cards are the app's grid
// unless the visitor chose the list; under 1024 px the page keeps its list default, which is the phone card.
if (matchMedia('(min-width:1024px)').matches) {
  try { document.body.dataset.view = localStorage.getItem('bg.predictions.view') === 'list' ? 'list' : 'grid'; } catch { document.body.dataset.view = 'grid'; }
}
