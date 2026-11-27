// Explicit opt-in by immutable commercial presentation ID.
export const independentFormatGroups=[
 ['908b9647-c242-4ba3-8f6a-2572555dbac1','591e2e64-0d6e-4f0f-a20c-a69d9826b15e'],
 ['81344289-250d-4984-955d-a1bed18ca96d','93869093-abab-4f7b-b84f-49661c319ddb'],
];
export const independentIds=independentFormatGroups.flat();
export const usesIndependentPieceStock=id=>independentIds.includes(id);
