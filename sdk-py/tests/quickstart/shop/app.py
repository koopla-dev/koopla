from koopla import Koopla
from .schemas import OrderPaid, RefundInput
from .refunds import refunds  # the artboard leaves this import out

app = Koopla(name="shop")

# events this app publishes
app.event("order.paid", OrderPaid)

# actions other apps can call
@app.action("refund_order", RefundInput)
def refund_order(input):
    return refunds.create(input)

app.connect()  # uses KOOPLA_TOKEN
