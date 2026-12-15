ALTER TABLE USUARIO
  ADD COLUMN telefone LONGTEXT NULL AFTER email;

UPDATE USUARIO u
JOIN PACIENTE p ON p.usuario_id=u.id
SET u.telefone=p.telefone
WHERE (u.telefone IS NULL OR u.telefone='') AND p.telefone IS NOT NULL AND p.telefone<>'';
