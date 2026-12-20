import { total } from '@fixture/core';

export const label = (price: number, quantity: number): string => `Total: ${total(price, quantity)}`;
