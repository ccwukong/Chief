-- What a workflow is told to remember (task 26.8) replaces the gists of 24.2. A gist the person saved becomes a note of its
-- workflow, one text that they can edit: what to do next time joins the sentence. Ideas nobody saved (24.1) are not notes.
UPDATE digest__knowledge SET statement = statement || ' (' || next || ')', next = '' WHERE status = 'saved' AND next <> '';
