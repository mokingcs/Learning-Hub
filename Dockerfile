FROM python:3.14-slim
WORKDIR /app
COPY server.py anki.py ./
COPY static ./static
COPY content ./content
ENV STUDY_HOST=0.0.0.0 STUDY_DB=/data/study.db PYTHONUNBUFFERED=1
RUN useradd --uid 10001 study && mkdir /data && chown study /data
USER study
EXPOSE 8000
CMD ["python", "server.py"]
