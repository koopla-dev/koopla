export interface Product {
  sku: string;
  name: string;
  price: number;
}

export async function listProducts(): Promise<Product[]> {
  return [];
}
