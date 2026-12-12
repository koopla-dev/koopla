"""The invoicer joins the hub here: it serves one action, create_invoice."""

from koopla import Call, Koopla

from .invoices import CreateInvoiceInput, Invoice, invoices

app = Koopla(name="invoicer")


# actions other apps can call
@app.action("create_invoice")
def create_invoice(input: CreateInvoiceInput, call: Call) -> Invoice:  # noqa: A002 - the SDK's name for an action's input
    """Create an invoice, or return the one this call already created."""
    return invoices.create(input, call.id)
