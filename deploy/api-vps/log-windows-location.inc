# Incluir somente no location que encaminha /pelegrini/ ao executável Windows.
access_log /var/log/nginx/access.log;
access_log /var/log/nginx/pelegrini-api-windows.log pelegrini_windows;
