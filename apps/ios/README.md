# Publicación de iPhone

Cada cambio acá en main inicia una versión nueva. La compilación y las pruebas de simulador corren en Macs de GitHub a demanda. La firma y la entrega a TestFlight son independientes del despliegue del servidor (ver docs/iphone/signing.md).

Si GitHub no consigue una Mac, el servidor consulta cada 15 minutos la última ejecución de iOS en main y pide repetir solo los trabajos fallidos tras 30 minutos, 2 horas y 6 horas desde el último fallo. Se cuentan también los reintentos manuales. Un error de compilación o prueba, una cancelación manual o una versión reemplazada no se reintentan. Construir avisa cuando se agota el límite o hace falta intervención. Una ejecución exitosa todavía requiere firma y procesamiento de Apple.
