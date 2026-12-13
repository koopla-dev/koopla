"""The shop's API."""

from fastapi import FastAPI
from pydantic import BaseModel

api = FastAPI(title="shop")


class Product(BaseModel):
    sku: str
    price: float


@api.get("/products/{sku}")
def get_product(sku: str) -> Product:
    return Product(sku=sku, price=9.5)
