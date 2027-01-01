FROM nginx:1.29-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=755 start.sh /start.sh
ENTRYPOINT ["/start.sh"]
