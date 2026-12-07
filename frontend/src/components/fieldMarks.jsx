// Inline marks for modal form labels: whether a field must be filled
// before the form can submit. Required fields validate on submit
// (red mark), optional ones save blank values as-is.

export const fieldRequired = (
	<span className="text-[10px] font-bold tracking-wide text-red-600">Required</span>
)
export const fieldOptional = <span className="text-[10px] font-normal text-muted">(optional)</span>
