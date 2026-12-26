FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENCV_IO_MAX_IMAGE_PIXELS=1048576
WORKDIR /app
COPY vps/requirements.txt /app/vps/requirements.txt
RUN pip install --no-cache-dir -r /app/vps/requirements.txt
COPY app.py models.py /app/
COPY vps /app/vps
RUN python models.py && groupadd -g 10001 facecheck && useradd -u 10001 -g 10001 -M -s /usr/sbin/nologin facecheck && mkdir /data && chown 10001:10001 /data
USER 10001:10001
EXPOSE 8766
CMD ["gunicorn","--bind","0.0.0.0:8766","--workers","1","--threads","2","--timeout","60","--access-logfile","-","vps.wsgi:app"]
