# koopla

Join a [Koopla](https://koopla.dev) hub from a Python app: publish its manifest, serve its actions and publish its events. FastAPI and Flask mount it in one line.

```python
from koopla import Koopla

app = Koopla(name="invoicer")

@app.action("create_invoice")
def create_invoice(input: CreateInvoiceInput) -> Invoice:
    return invoices.create(input)
```

Read the [quickstart](https://koopla.dev/docs/quickstart). MIT.
