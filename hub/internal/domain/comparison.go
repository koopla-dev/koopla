package domain

import (
	"encoding/json"
	"fmt"
)

// Comparing any two stored versions of an app, for the Contracts page
// (ADR-0023 §2).

// ContractComparison is two stored versions of an app compared with the
// rules of one revision of the active set (ADR-0023 §2). From is the
// report's before and To its after. Revision is 0 when no set was ever
// applied, and then no finding has rules.
type ContractComparison struct {
	App      AppID
	From, To Version
	Revision int
	Report   CompatReport
}

// ContractComparisonQuery names the two versions to compare, by their
// exact text.
type ContractComparisonQuery struct {
	From, To string
}

// ParseContractComparisonQuery checks a comparison's query, as a JSON
// object with one member per parameter, against ContractComparisonQuery in
// hub-api.schema.json. It returns an *InvalidQueryError for a query that
// breaks it: a version missing, given twice or not a version.
func ParseContractComparisonQuery(doc []byte) (ContractComparisonQuery, error) {
	if err := checkQuery("ContractComparisonQuery", doc); err != nil {
		return ContractComparisonQuery{}, err
	}
	var d struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if err := json.Unmarshal(doc, &d); err != nil {
		return ContractComparisonQuery{}, fmt.Errorf("decode the query: %w", err)
	}
	return ContractComparisonQuery(d), nil
}
