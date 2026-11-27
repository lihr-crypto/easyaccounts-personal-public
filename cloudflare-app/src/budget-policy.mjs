export function hiddenRental(project){
  return project.familyKey ? project.familyKey==='rent' : /^(租房|房租)$/.test(project.name.trim())
}

export const includedInBudget=project=>project.budgetEnabled!==false&&!hiddenRental(project)
