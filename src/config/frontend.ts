/** Los enlaces de clientes deben funcionar fuera de la red del operador. */
export function frontendConfig(origins: string[]) {
  return {
    CORS_ORIGINS: origins,
    FRONTEND_ORIGIN: ["https://courierboxlogistics.com"] as const,
  };
}
