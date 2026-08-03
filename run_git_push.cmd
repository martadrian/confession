@echo off
set GIT="C:\Program Files\Git\cmd\git.exe"

echo Adding changes...
%GIT% add .

echo Committing...
%GIT% commit -m "fix: vercel routing config"

echo Pushing...
%GIT% push

echo Done.
