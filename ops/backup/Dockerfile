FROM alpine:3.21
RUN apk add --no-cache postgresql17-client mongodb-tools aws-cli coreutils
COPY backup.sh restore.sh loop.sh /opt/backup/
RUN chmod +x /opt/backup/*.sh
CMD ["/opt/backup/loop.sh"]
