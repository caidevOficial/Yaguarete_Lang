# 🌱 Green Software en YAGUARETÉ

YAGUARETÉ incluye mejoras para gastar menos energía, memoria e internet, y una herramienta educativa para que los estudiantes vean cuánto "cuesta" su algoritmo.

## Modo `--eco` (para clase)

```bash
yaguarete run sort.yaguarete --eco
yaguarete sort.yaguarete --eco
```

Al terminar el programa se muestra una tarjeta con:

- **Semáforo ecológico**: 🟢 Óptimo (< 50.000 pasos), 🟡 Moderado (< 1.000.000), 🟠 Intensivo (≥ 1.000.000).
- **Métricas**: tiempo, pasos de la máquina virtual, memoria pico y operaciones de disco.
- **Estimación de energía y CO₂** (aproximada, con fines didácticos).
- **Consejo** automático según el resultado.

La intensidad de carbono de la red eléctrica es configurable (por defecto 475 gCO₂/kWh):

```powershell
$env:YAGUARETE_GRID_INTENSITY = "120"
```

> `--eco` usa siempre la máquina virtual, aunque se pida `--engine ast`.

### En el REPL

Escribe `:eco` para activar o desactivar una línea con tiempo y energía estimada después de cada evaluación.

### Actividad sugerida

Escribir dos soluciones al mismo problema (por ejemplo, búsqueda lineal vs. binaria, o burbuja vs. otro orden) y comparar el semáforo y los pasos de cada una.

## Mejoras internas

| Área | Cambio |
| :--- | :--- |
| Archivos | Lectura línea a línea (memoria constante) y escritura con buffer |
| Máquina virtual | Menos copias en el bucle principal y estructuras con hash más rápido |
| Actualizaciones | Caché de 12 h, consulta condicional (ETag) y cero red si ya estás al día |
| VS Code | Sin procesos intermedios, sin chequeos duplicados, ícono 99 % más liviano |
| Imágenes | PNG recomprimidos sin pérdida de píxeles |
| CI/CD | Pruebas livianas en cada cambio; instaladores solo en releases; caché de Rust |

## Variables de entorno

| Variable | Efecto |
| :--- | :--- |
| `YAGUARETE_NO_UPDATE_CHECK=1` | No consulta nuevas versiones |
| `YAGUARETE_ECO_OFFLINE=1` | Modo sin red (aulas sin internet) |
| `YAGUARETE_GRID_INTENSITY` | gCO₂/kWh usado en la estimación |
| `NO_COLOR=1` | Salida sin colores |
